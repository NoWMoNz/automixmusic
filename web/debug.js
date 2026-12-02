// Diagnostics overlay for real devices. Enable by adding "&debug=1" to the share link.
// Shows both decks, what the lock screen was told, and an event log that survives screen lock.

export const VERSION = "2026-12-02.17";

export function installDebug(getPlayer) {
  window.__getPlayer = getPlayer; // lets automated tests read the planned transition
  const log = [];
  const t0 = Date.now();
  const push = (msg) => {
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    const hidden = document.visibilityState === "hidden" ? " [ล็อก]" : "";
    log.unshift(`${s}s ${msg}${hidden}`);
    log.length = Math.min(log.length, 60);
  };

  // Record what we tell the lock screen.
  const ms = navigator.mediaSession;
  if (ms) {
    const proto = Object.getPrototypeOf(ms);
    const desc = Object.getOwnPropertyDescriptor(proto, "metadata");
    if (desc?.set) {
      Object.defineProperty(ms, "metadata", {
        configurable: true,
        get() { return desc.get.call(ms); },
        set(v) { push(`metadata ← "${v?.title?.slice(0, 30) ?? "null"}" art=${v?.artwork?.length ?? 0}`); desc.set.call(ms, v); },
      });
    }
    const sps = ms.setPositionState?.bind(ms);
    let last = { pos: -99, dur: -1 };
    if (sps) ms.setPositionState = (s) => {
      try {
        sps(s);
        if (s?.duration !== last.dur || Math.abs((s?.position ?? 0) - last.pos) > 15) {
          push(`position ← ${s?.position?.toFixed?.(0)}/${s?.duration?.toFixed?.(0)}`);
          last = { pos: s?.position ?? 0, dur: s?.duration };
        }
      } catch (e) { push(`position ✖ ${e.name}: ${e.message}`); }
    };
    const sah = ms.setActionHandler.bind(ms);
    window.__mediaHandlers = {}; // lets automated tests press lock-screen buttons
    ms.setActionHandler = (action, fn) => {
      const wrapped = fn ? (d) => {
        push(`ACTION ${action} ${d?.seekTime?.toFixed?.(1) ?? ""}`);
        try { const r = fn(d); r?.catch?.((e) => push(`ACTION ${action} ✖ ${e?.name}: ${e?.message}`)); }
        catch (e) { push(`ACTION ${action} ✖ ${e?.name}: ${e?.message}`); }
      } : null;
      window.__mediaHandlers[action] = wrapped;
      try { sah(action, wrapped); push(`handler ${action} ✓`); }
      catch (e) { push(`handler ${action} ✖ ${e.name}`); }
    };
  } else {
    push("ไม่มี navigator.mediaSession");
  }
  document.addEventListener("visibilitychange", () => push(`visibility=${document.visibilityState}`));

  const panel = document.createElement("pre");
  panel.style.cssText = "position:fixed;inset:auto 0 0 0;max-height:55vh;overflow:auto;margin:0;padding:8px;" +
    "background:#000d;color:#cfc;font:11px/1.35 ui-monospace,monospace;z-index:99;white-space:pre-wrap";
  document.body.append(panel);

  const hooked = new WeakSet();
  const deckLine = (p, d) => {
    const a = d.audio;
    const role = d === p.activeDeck ? "ACTIVE" : "idle  ";
    return `${role} #${d.n} ${a.paused ? "paused" : "PLAY"} muted=${a.muted} ` +
      `${a.currentTime.toFixed(0)}/${Number.isFinite(a.duration) ? a.duration.toFixed(0) : "?"} rs=${a.readyState} ` +
      `"${(d.track?.title ?? "-").slice(0, 24)}"`;
  };

  setInterval(() => {
    const p = getPlayer();
    if (p?.ctx && !hooked.has(p.ctx)) {
      hooked.add(p.ctx);
      p.ctx.addEventListener("statechange", () => push(`ctx ${p.ctx.state}`));
    }
    if (p) {
      for (const d of p.decks) {
        if (hooked.has(d.audio)) continue;
        hooked.add(d.audio);
        for (const ev of ["playing", "pause", "ended", "error", "stalled"]) {
          d.audio.addEventListener(ev, () => push(`deck#${d.n} ${ev}`));
        }
      }
    }
    const md = ms?.metadata;
    panel.textContent = [
      `debug v${VERSION}  ctx=${p?.ctx?.state ?? "-"}  mix=${p?.mix ? "yes" : "no"}`,
      `lockscreen: "${md?.title?.slice(0, 30) ?? "null"}" art=${md?.artwork?.[0]?.src?.slice(-30) ?? "-"} state=${ms?.playbackState ?? "-"}`,
      ...(p ? p.decks.map((d) => deckLine(p, d)) : ["(ยังไม่มีตัวเล่น)"]),
      "──────── log (ใหม่สุดอยู่บน) ────────",
      ...log,
    ].join("\n");
  }, 500);

  push(`installed v${VERSION}`);
}
