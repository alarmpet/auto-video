// Compact floating toast stack (bottom-right) for SC console action feedback.

let stack = null;
function ensureStack() {
  if (stack) return stack;
  stack = document.createElement("div");
  stack.className = "toast-stack";
  document.body.appendChild(stack);
  return stack;
}

const ICONS = { pending: "⏳", running: "⏳", done: "✅", failed: "❌" };
const active = new Map();

export function showToast({ id, title, status = "pending" }) {
  const root = ensureStack();
  let el = active.get(id);
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    root.appendChild(el);
    active.set(id, el);
  }
  el.className = `toast ${status}`;
  el.innerHTML = `<span class="toast-icon">${ICONS[status] || "•"}</span><span class="toast-title">${title}</span>`;

  if (status === "done" || status === "failed") {
    clearTimeout(el._fadeTimer);
    el._fadeTimer = setTimeout(() => {
      el.classList.add("toast-out");
      setTimeout(() => {
        el.remove();
        active.delete(id);
      }, 300);
    }, 4000);
  }
  return el;
}

export function updateToast(id, patch) {
  const el = active.get(id);
  if (!el) return;
  showToast({ id, title: patch.title ?? el.querySelector(".toast-title")?.textContent ?? "", status: patch.status || "pending" });
}
