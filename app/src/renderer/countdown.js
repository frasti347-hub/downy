const $ = (id) => document.getElementById(id);

let countdown = null;
let timer = null;

function formatRemaining(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}:${String(rem).padStart(2, "0")}`;
}

function render() {
  if (!countdown) {
    $("msg").textContent = "";
    return;
  }
  const lead = countdown.action === "shutdown" ? "Windows shuts down in" : "Windows goes to sleep in";
  $("msg").textContent = `${lead} ${formatRemaining(countdown.at - Date.now())}`;
}

function applySchedule(view) {
  countdown = view?.countdown || null;
  render();
  if (countdown && !timer) {
    timer = setInterval(render, 250);
  } else if (!countdown && timer) {
    clearInterval(timer);
    timer = null;
  }
}

async function cancel() {
  const btn = $("cancel");
  btn.disabled = true;
  const res = await downy.cancelCountdown();
  if (!res.ok) btn.disabled = false;
}

(async function init() {
  paintIcons();
  const btn = $("cancel");
  btn.focus();
  btn.onclick = cancel;
  window.addEventListener("focus", () => btn.focus());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => e.preventDefault());

  downy.onSchedule(applySchedule);
  const res = await downy.getSchedule();
  if (res.ok) applySchedule(res.data);
})();
