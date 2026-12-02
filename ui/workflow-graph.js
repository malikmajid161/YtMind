/** Draws event-driven connections between measured workflow nodes.
 * Only active execution edges animate. Resize updates are coalesced per frame.
 */
const svgNode = (tag, attributes) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes))
    node.setAttribute(name, String(value));
  return node;
};

export class WorkflowGraph {
  constructor(shell, cards) {
    this.shell = shell;
    this.cards = cards;
    this.plan = [];
    this.connected = true;
    this.frame = null;
    this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    this.svg = svgNode("svg", {
      class: "workflow-connections",
      "aria-hidden": "true",
      focusable: "false",
    });
    shell.prepend(this.svg);
    this.schedule = () => {
      if (this.frame !== null) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.draw();
      });
    };
    this.observer = new ResizeObserver(this.schedule);
    this.observer.observe(shell);
    for (const node of cards.children) this.observer.observe(node);
    this.reducedMotion.addEventListener("change", this.schedule);
  }

  setPlan(plan) {
    this.plan = ["source", ...plan];
    this.schedule();
  }

  setConnected(connected) {
    this.connected = connected;
    this.schedule();
  }

  draw() {
    const bounds = this.shell.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    this.svg.setAttribute("viewBox", `0 0 ${bounds.width} ${bounds.height}`);
    this.svg.replaceChildren();
    const point = (rect) => ({
      left: rect.left - bounds.left,
      right: rect.right - bounds.left,
      top: rect.top - bounds.top,
      bottom: rect.bottom - bounds.top,
      x: rect.left - bounds.left + rect.width / 2,
      y: rect.top - bounds.top + rect.height / 2,
    });
    for (let index = 1; index < this.plan.length; index++) {
      const from = this.cards.querySelector(
        `[data-agent="${this.plan[index - 1]}"]`,
      );
      const to = this.cards.querySelector(`[data-agent="${this.plan[index]}"]`);
      if (!from || !to) continue;
      const a = point(from.getBoundingClientRect()),
        b = point(to.getBoundingClientRect());
      let path;
      if (
        Math.abs(a.top - b.top) < 2 &&
        b.left - a.right > 0 &&
        b.left - a.right < 40
      ) {
        path = `M ${a.right} ${a.y} L ${b.left} ${b.y}`;
      } else if (b.top - a.bottom > 0 && b.top - a.bottom < 40) {
        const lane = (a.bottom + b.top) / 2;
        path = `M ${a.x} ${a.bottom} V ${lane} H ${b.x} V ${b.top}`;
      } else {
        path = `M ${a.x} ${a.bottom} V ${a.bottom + 12} H 8 V ${b.top - 12} H ${b.x} V ${b.top}`;
      }
      const state =
        to.dataset.state === "running" && this.connected
          ? "running"
          : from.dataset.state === "completed" &&
              to.dataset.state === "completed"
            ? "completed"
            : "waiting";
      this.svg.append(
        svgNode("path", {
          d: path,
          "data-state": state,
          "data-from": this.plan[index - 1],
          "data-to": this.plan[index],
          fill: "none",
        }),
      );
      if (state === "running" && !this.reducedMotion.matches) {
        const packet = svgNode("circle", { r: 4, class: "workflow-packet" });
        packet.append(
          svgNode("animateMotion", {
            dur: "1.6s",
            repeatCount: "indefinite",
            path,
          }),
        );
        this.svg.append(packet);
      }
    }
  }

  dispose() {
    this.observer.disconnect();
    this.reducedMotion.removeEventListener("change", this.schedule);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
  }
}
