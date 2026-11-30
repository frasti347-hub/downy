// A token bucket that hands out bytes, for the download speed limit.
//
// A connection asks take(n) before it reads on, and waits until n bytes may pass. The waiters
// form one first-in, first-out queue, so every connection that shares a limiter gets an equal
// turn. A bucket with a rate of 0 means no limit and lets everything pass at once.
const { AbortError } = require("./segmented");

const BURST_SECS = 0.25; // the bucket holds a quarter second of bytes, so a pause cannot bank a long burst that breaks the cap.
const MIN_BURST = 16 * 1024; // a floor so a very low rate still lets a normal read through in one go.

class Limiter {
  // rate is in bytes per second.
  constructor(rate = 0) {
    this._rate = 0;
    this.tokens = 0; // bytes that may pass now. Negative while a chunk bigger than the bucket is paid off.
    this.stamp = performance.now();
    this.queue = []; // waiters in arrival order: { n, done }
    this.timer = null;
    this.setRate(rate);
  }

  get rate() {
    return this._rate;
  }

  capacity() {
    return Math.max(MIN_BURST, this._rate * BURST_SECS);
  }

  refill() {
    const now = performance.now();
    if (this._rate) this.tokens = Math.min(this.capacity(), this.tokens + ((now - this.stamp) / 1000) * this._rate);
    this.stamp = now;
  }

  // Takes effect at once. Bytes earned at the old rate up to now stay earned, and a rate of 0 lets every waiter go.
  setRate(rate) {
    this.refill();
    const was = this._rate;
    this._rate = Number.isFinite(rate) && rate > 0 ? rate : 0;
    if (!this._rate) this.tokens = 0;
    else if (!was) this.tokens = this.capacity();
    else this.tokens = Math.min(this.tokens, this.capacity());
    this.pump();
  }

  // Resolves once n bytes may pass. The first waiter goes as soon as the bucket is above zero, even when
  // n is more than it holds, so a chunk bigger than the bucket cannot wait forever. The bucket then goes
  // below zero by the excess, and the next waiter pays that off first.
  take(n, signal) {
    if (signal?.aborted) return Promise.reject(new AbortError());
    if (!this._rate || !(n > 0)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = { n };
      const onAbort = () => {
        this.queue.splice(this.queue.indexOf(waiter), 1);
        reject(new AbortError());
        this.pump();
      };
      waiter.done = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiter);
      this.pump();
    });
  }

  // Counts n bytes that passed somewhere else, such as through yt-dlp, without waiting.
  charge(n) {
    if (!this._rate || !(n > 0)) return;
    this.refill();
    this.tokens -= n;
    this.pump();
  }

  // Lets waiters go while the bucket is above zero, then sets one timer for when it climbs back above zero.
  pump() {
    this.refill();
    while (this.queue.length && (!this._rate || this.tokens > 0)) {
      const waiter = this.queue.shift();
      if (this._rate) this.tokens -= waiter.n;
      waiter.done();
    }
    clearTimeout(this.timer);
    this.timer = null;
    if (this.queue.length) {
      const wait = Math.max(1, Math.ceil((-this.tokens / this._rate) * 1000));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
    }
  }
}

// The smallest rate above zero among the given ones, or 0 when none is set.
function tightest(...rates) {
  const set = rates.filter((r) => r > 0);
  return set.length ? Math.min(...set) : 0;
}

module.exports = { Limiter, tightest, BURST_SECS, MIN_BURST };
