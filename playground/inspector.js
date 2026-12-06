/**
 * Render an interactive DOM inspector widget for any `@signal-fsm` service.
 * Works inside `@observablehq/notebook-kit` cells via `display(inspectService(service, label))`.
 */
export function inspectService(service, label = "Service Inspector") {
  const root = document.createElement("div");
  root.style.cssText =
    "border:1px solid #cbd5e1;border-radius:8px;padding:12px;margin:8px 0;font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;";

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:600;";

  const titleEl = document.createElement("span");
  titleEl.textContent = label;

  const badge = document.createElement("span");
  badge.style.cssText =
    "padding:2px 10px;border-radius:999px;font-size:12px;background:#e0e7ff;color:#3730a3;border:1px solid #6366f1;";

  header.append(titleEl, badge);

  const grid = document.createElement("div");
  grid.style.cssText =
    "display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;";

  const makeBox = (heading) => {
    const wrap = document.createElement("div");
    const lbl = document.createElement("div");
    lbl.textContent = heading;
    lbl.style.cssText = "font-size:11px;color:#475569;margin-bottom:4px;";
    const pre = document.createElement("pre");
    pre.style.cssText =
      "margin:0;padding:8px;border-radius:6px;background:#fff;border:1px solid #e2e8f0;font-size:12px;overflow:auto;";
    wrap.append(lbl, pre);
    return { wrap, pre };
  };

  const ctxBox = makeBox("Context");
  const outBox = makeBox("Latest Outputs");
  grid.append(ctxBox.wrap, outBox.wrap);

  const controls = document.createElement("div");
  controls.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";

  const payloadInput = document.createElement("input");
  payloadInput.placeholder = "Optional JSON or string payload...";
  payloadInput.style.cssText =
    "padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;min-width:200px;";

  const buttonsWrap = document.createElement("div");
  buttonsWrap.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";

  controls.append(payloadInput, buttonsWrap);

  const sendResult = document.createElement("div");
  sendResult.style.cssText = "margin-top:8px;font-size:12px;color:#475569;";

  root.append(header, grid, controls, sendResult);

  const render = () => {
    const cur = service.current();
    const isFinal = service.isFinal();
    badge.textContent = isFinal ? `${cur} (final)` : cur;
    badge.style.background = isFinal ? "#dcfce7" : "#e0e7ff";
    badge.style.color = isFinal ? "#166534" : "#3730a3";
    badge.style.borderColor = isFinal ? "#22c55e" : "#6366f1";

    ctxBox.pre.textContent = JSON.stringify(service.context(), null, 2);
    outBox.pre.textContent = JSON.stringify(service.outputs(), null, 2);

    buttonsWrap.innerHTML = "";
    const def = service.machine.states[cur];
    const events = def ? Object.keys(def.transitions) : [];
    if (events.length === 0) {
      const none = document.createElement("span");
      none.textContent = "No outgoing transitions";
      none.style.cssText = "font-size:12px;color:#64748b;";
      buttonsWrap.append(none);
    } else {
      for (const ev of events) {
        const btn = document.createElement("button");
        btn.textContent = ev;
        btn.style.cssText =
          "padding:4px 10px;border-radius:6px;border:1px solid #6366f1;background:#fff;color:#3730a3;font-size:12px;font-weight:600;cursor:pointer;";
        btn.onclick = () => {
          let payload = undefined;
          const raw = payloadInput.value.trim();
          if (raw !== "") {
            try {
              payload = JSON.parse(raw);
            } catch {
              payload = raw;
            }
          }
          const res = service.send(ev, payload);
          sendResult.textContent = `Last send("${ev}") returned: ${
            res === null ? "null (blocked / unhandled)" : JSON.stringify(res)
          }`;
          render();
        };
        buttonsWrap.append(btn);
      }
    }
  };

  if (typeof service.subscribe === "function") {
    service.subscribe(() => render());
  } else {
    render();
  }

  return root;
}
