/* Sniffer AI answer renderer, shared by the dashboard (static/answer.js) and the customer phone app
   (a copy next to customer-app/index.html). Turns the AI's Markdown + "pictures" list into:
   a short summary card, numbered step cards (tap the number to tick a step off) with a drawn picture
   under each step that has one, and collapsed "Why" / "Details" sections.
   Everything is built from escaped text: no HTML from the AI is ever inserted.

   SnifferAnswer.render(text, pictures, {id, panel})  -> HTML string
     id:    stable key of the message (ticked steps are remembered per browser)
     panel: the sniffer's sockets left to right [{label, kind: "usb"|"rj45"}] for "port" pictures */
(function (root) {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

  // ---------- inline Markdown ----------
  function inline(s) {
    const codes = [];
    let h = esc(s).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    h = h.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])_([^_]+)_(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return h.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
  }

  // ---------- block Markdown -> [{t, ...}] ----------
  function blocks(text) {
    const out = [];
    let para = [], list = null;
    const flush = () => { if (para.length) out.push({ t: "p", text: para.join(" ") }); para = []; };
    const endList = () => { list = null; };
    const lines = String(text || "").replace(/\r/g, "").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], trimmed = line.trim();
      if (!trimmed) { flush(); if (list && !/^\s+\S|^\s*(\d+[.)]|[-*+])\s/.test(lines[i + 1] || "")) endList(); continue; }
      let m;
      if ((m = trimmed.match(/^(#{1,4})\s+(.*)$/))) { flush(); endList(); out.push({ t: "h", level: m[1].length, text: m[2].replace(/#+\s*$/, "") }); continue; }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flush(); endList(); continue; }
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        flush(); endList();
        const rows = [];
        for (; i < lines.length && lines[i].trim().startsWith("|"); i++) {
          const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
          if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        }
        i--;
        out.push({ t: "table", rows });
        continue;
      }
      if (trimmed.startsWith(">")) { flush(); endList(); out.push({ t: "quote", text: trimmed.replace(/^>\s?/, "") }); continue; }
      const indent = line.match(/^\s*/)[0].length;
      const ol = trimmed.match(/^(\d+)[.)]\s+(.*)$/), ul = trimmed.match(/^[-*+]\s+(.*)$/);
      if (ol || ul) {
        flush();
        const kind = ol ? "ol" : "ul", body = ol ? ol[2] : ul[1];
        if (list && indent >= 2 && list.items.length) {      // nested: a sub-list of the last item
          list.items[list.items.length - 1].sub.push(body);
          continue;
        }
        if (!list || list.t !== kind) { list = { t: kind, items: [] }; out.push(list); }
        list.items.push({ text: body, sub: [] });
        continue;
      }
      if (list && indent >= 2 && list.items.length) {        // continuation of the last list item
        const it = list.items[list.items.length - 1];
        if (it.sub.length) it.sub[it.sub.length - 1] += " " + trimmed; else it.text += " " + trimmed;
        continue;
      }
      endList();
      para.push(trimmed);
    }
    flush();
    return out;
  }

  function blockHtml(b) {
    if (b.t === "p") return `<p>${inline(b.text)}</p>`;
    if (b.t === "h") return `<h4>${inline(b.text)}</h4>`;
    if (b.t === "quote") return `<blockquote>${inline(b.text)}</blockquote>`;
    if (b.t === "table") {
      const [head, ...rest] = b.rows;
      return `<div class="ans-table"><table><thead><tr>${(head || []).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`
        + `<tbody>${rest.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    }
    const items = b.items.map((it) => `<li>${inline(it.text)}${it.sub.length ? `<ul>${it.sub.map((s) => `<li>${inline(s)}</li>`).join("")}</ul>` : ""}</li>`);
    return `<${b.t}>${items.join("")}</${b.t}>`;
  }

  // ---------- pictures (inline SVG, colours from the page's CSS variables) ----------
  function kindOf(name) {
    const n = String(name || "").toLowerCase();
    if (/sniffer/.test(n)) return "sniffer";
    if (/modem|\bont\b|gateway|starlink dish/.test(n)) return "modem";
    if (/switch/.test(n)) return "switch";
    if (/phone|iphone|android|pixel|galaxy/.test(n)) return "phone";
    if (/laptop|\bpc\b|computer|desktop|macbook|notebook/.test(n)) return "laptop";
    if (/\btv\b|roku|television|fire stick|chromecast/.test(n)) return "tv";
    if (/router|mesh|node|extender|satellite|access point|\bap\b|asus|wi-?fi/.test(n)) return "router";
    return "box";
  }

  // A device drawn centred on (x, y), with its name underneath.
  function dev(x, y, name, o = {}) {
    const kind = o.kind || kindOf(name), cls = ["pd", o.dim ? "dim" : "", o.hl ? "hl" : ""].join(" ");
    const w = o.w || 84, h = o.h || 42, L = x - w / 2, T = y - h / 2;
    let g;
    if (kind === "phone") {
      g = `<rect class="pd-body" x="${x - 15}" y="${y - 24}" width="30" height="48" rx="6"/><rect class="pd-mark" x="${x - 6}" y="${y + 17}" width="12" height="2" rx="1"/>`;
    } else if (kind === "laptop") {
      g = `<rect class="pd-body" x="${x - 30}" y="${y - 22}" width="60" height="36" rx="3"/><path class="pd-body" d="M${x - 40} ${y + 18}h80l-6 6h-68z"/>`;
    } else if (kind === "tv") {
      g = `<rect class="pd-body" x="${x - 38}" y="${y - 24}" width="76" height="42" rx="3"/><path class="pd-mark-s" d="M${x - 12} ${y + 24}h24M${x} ${y + 18}v6"/>`;
    } else {
      g = `<rect class="pd-body" x="${L}" y="${T}" width="${w}" height="${h}" rx="8"/>`;
      if (kind === "router") g = `<path class="pd-mark-s" d="M${L + 16} ${T}l-6 -14M${L + w - 16} ${T}l6 -14"/>` + g
        + `<circle class="pd-led" cx="${x - 10}" cy="${y}" r="3"/><circle class="pd-led" cx="${x}" cy="${y}" r="3"/><circle class="pd-led" cx="${x + 10}" cy="${y}" r="3"/>`;
      else if (kind === "modem") g += `<circle class="pd-led" cx="${x - 20}" cy="${y - 6}" r="3"/><circle class="pd-led" cx="${x - 8}" cy="${y - 6}" r="3"/><circle class="pd-led" cx="${x + 4}" cy="${y - 6}" r="3"/><path class="pd-mark-s" d="M${x - 24} ${y + 8}h48"/>`;
      else if (kind === "sniffer" || kind === "switch") {
        const n = kind === "switch" ? 5 : 4, pw = 9, gap = (w - 20 - n * pw) / (n - 1);
        for (let i = 0; i < n; i++) g += `<rect class="pd-mark" x="${L + 10 + i * (pw + gap)}" y="${y - 2}" width="${pw}" height="9" rx="1.5"/>`;
        if (kind === "sniffer") g += `<circle class="pd-led on" cx="${L + 12}" cy="${T + 9}" r="2.5"/>`;
      }
    }
    const label = name ? `<text class="pd-name" x="${x}" y="${y + (o.labelDy || h / 2 + 17)}" text-anchor="middle">${esc(cut(name, 20))}</text>` : "";
    return `<g class="${cls}">${g}${label}</g>`;
  }

  const tag = (x, y, text, anchor = "middle", cls = "") => {
    if (!text) return "";
    const t = cut(text, 12), w = t.length * 6.6 + 12;
    const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    return `<g class="ptag ${cls}"><rect x="${x0}" y="${y - 10}" width="${w}" height="18" rx="9"/><text x="${x0 + w / 2}" y="${y + 3}" text-anchor="middle">${esc(t)}</text></g>`;
  };
  const badge = (x, y, sym, cls) => `<g class="pbadge ${cls}"><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 4.5}" text-anchor="middle">${sym}</text></g>`;
  const svg = (h, body, label) => `<svg viewBox="0 0 320 ${h}" role="img" aria-label="${esc(label)}">${body}</svg>`;
  const end = (e) => e ? [e.device, e.port].filter(Boolean).join(" ") : "";

  const PICS = {
    cable(p) {
      const a = p.a, b = p.b, act = p.action === "disconnect" ? "disconnect" : p.action === "move" && p.from ? "move" : "connect";
      if (act === "move") {
        const f = p.from;
        const body = dev(58, 92, a.device) + dev(262, 38, f.device, { dim: true }) + dev(262, 140, b.device, { hl: true })
          + `<path class="pc-old" d="M100 86 C150 86 170 38 220 38"/>` + badge(162, 58, "✕", "bad")
          + `<path class="pc-new" d="M100 98 C150 98 170 140 220 140"/>` + badge(162, 122, "→", "ok")
          + tag(104, 72, a.port, "start") + tag(216, 20, f.port, "end", "dim") + tag(216, 122, b.port, "end", "ok");
        return { svg: svg(186, body, `Move cable from ${end(f)} to ${end(b)}`),
          cap: `Keep the cable in <b>${esc(end(a))}</b>. Move its other end from <s>${esc(end(f))}</s> to <b>${esc(end(b))}</b>.` };
      }
      const on = act === "connect";
      const body = dev(58, 52, a.device) + dev(262, 52, b.device, { hl: on })
        + `<path class="${on ? "pc-new" : "pc-old"}" d="M100 52 H220"/>` + badge(160, 52, on ? "+" : "✕", on ? "ok" : "bad")
        + tag(104, 32, a.port, "start", on ? "ok" : "") + tag(216, 32, b.port, "end", on ? "ok" : "");
      return { svg: svg(100, body, (on ? "Plug in: " : "Unplug: ") + `${end(a)} to ${end(b)}`),
        cap: on ? `Plug a cable from <b>${esc(end(a))}</b> into <b>${esc(end(b))}</b>.`
          : `Unplug the cable between <b>${esc(end(a))}</b> and <b>${esc(end(b))}</b>.` };
    },

    port(p, o) {
      const want = String(p.port || "").toLowerCase();
      let socks = kindOf(p.device) === "sniffer" && Array.isArray(o.panel) && o.panel.length
        ? o.panel.map((s) => ({ label: s.label, kind: s.kind || (/^usb/i.test(s.label) ? "usb" : "rj45") })) : null;
      if (!socks || !socks.some((s) => s.label.toLowerCase() === want))
        socks = ["", p.port, "", ""].map((l, i) => ({ label: l, kind: /^usb/i.test(p.port || "") && i === 1 ? "usb" : "rj45", ghost: i !== 1 }));
      const n = socks.length, cw = Math.min(56, 296 / n), x0 = 160 - (cw * n) / 2;
      let body = `<rect class="pp-case" x="${x0 - 8}" y="34" width="${cw * n + 16}" height="58" rx="8"/>`;
      socks.forEach((s, i) => {
        const cx = x0 + cw * i + cw / 2, hit = s.label && s.label.toLowerCase() === want;
        const shape = s.kind === "usb"
          ? `<rect x="${cx - 16}" y="50" width="32" height="12" rx="2"/>`
          : `<path d="M${cx - 15} 44h30v17h-8v5h-14v-5h-8z"/>`;
        body += `<g class="pp-sock${hit ? " hit" : ""}${s.ghost ? " ghost" : ""}">${shape}</g>`
          + (s.label ? `<text class="pp-lab${hit ? " hit" : ""}" x="${cx}" y="84" text-anchor="middle">${esc(cut(s.label, 8))}</text>` : "");
        if (hit) body += `<path class="pp-arrow" d="M${cx} 6v18M${cx - 7} 17l7 8 7-8"/>`;
      });
      body += `<text class="pd-name" x="${x0 - 4}" y="112">${esc(cut(p.device || "", 30))}</text>`;
      return { svg: svg(120, body, `${p.device || ""} ${p.port || ""}`), cap: `<b>${esc(p.device || "")}</b>: use the socket labelled <b>${esc(p.port || "")}</b>.` };
    },

    restart(p) {
      const wait = p.wait_s || 30, wt = wait >= 120 ? `${Math.round(wait / 60)} min` : `${wait} s`;
      const sock = (x, y) => `<rect class="pr-sock" x="${x - 14}" y="${y - 16}" width="28" height="32" rx="5"/><path class="pr-slot" d="M${x - 5} ${y - 6}v8M${x + 5} ${y - 6}v8"/>`;
      const plug = (x, y, cls) => `<g class="pr-plug ${cls}"><path d="M${x} ${y - 5}v-6M${x + 10} ${y - 5}v-6"/><rect x="${x - 5}" y="${y - 5}" width="20" height="18" rx="3"/><path d="M${x + 5} ${y + 13}v14"/></g>`;
      const body = dev(160, 26, null, { kind: kindOf(p.device), w: 70, h: 30 })
        + `<text class="pd-name" x="160" y="62" text-anchor="middle">${esc(cut(p.device || "", 28))}</text>`
        // 1 unplug
        + sock(40, 104) + plug(62, 96, "out") + `<path class="pr-gap" d="M52 92l8 8M60 92l-8 8"/>`
        + `<text class="pr-t" x="52" y="146" text-anchor="middle">1 Unplug power</text>`
        // 2 wait
        + `<circle class="pr-clock" cx="160" cy="104" r="20"/><path class="pr-hand" d="M160 92v12l8 6"/>`
        + `<text class="pr-t" x="160" y="146" text-anchor="middle">2 Wait ${esc(wt)}</text>`
        // 3 plug back
        + sock(266, 104) + plug(261, 104, "in")
        + `<text class="pr-t" x="268" y="146" text-anchor="middle">3 Plug back in</text>`
        + `<path class="pr-arrow" d="M96 104h26M114 98l8 6-8 6M198 104h26M216 98l8 6-8 6"/>`;
      return { svg: svg(156, body, `Restart ${p.device || ""}`),
        cap: `Unplug <b>${esc(p.device || "the device")}</b> from power, wait ${esc(wt)}, plug it back in, then give it a few minutes until its lights settle.` };
    },

    settings(p) {
      const path = (p.path || []).slice(0, 5), rows = [...path, p.set].filter(Boolean);
      const h = 66 + rows.length * 34;
      let body = `<rect class="ph-body" x="80" y="4" width="160" height="${h - 8}" rx="18"/>`
        + `<rect class="ph-bar" x="80" y="4" width="160" height="34" rx="18"/><rect class="ph-bar" x="80" y="22" width="160" height="16"/>`
        + `<text class="ph-app" x="160" y="26" text-anchor="middle">${esc(cut(p.app || "Settings", 22))}</text>`;
      rows.forEach((r, i) => {
        const y = 48 + i * 34, last = i === rows.length - 1 && p.set;
        body += `<g class="ph-row${last ? " hit" : ""}"><rect x="90" y="${y}" width="140" height="28" rx="7"/>`
          + `<text x="${last ? 100 : 116}" y="${y + 18}">${esc(cut(r, last ? 20 : 17))}</text>`
          + (last ? "" : `<circle class="ph-num" cx="103" cy="${y + 14}" r="7"/><text class="ph-numt" x="103" y="${y + 18}" text-anchor="middle">${i + 1}</text><path class="ph-chev" d="M218 ${y + 9}l5 5-5 5"/>`) + "</g>";
      });
      return { svg: svg(h, body, `${p.app || ""}: ${rows.join(" > ")}`),
        cap: `In <b>${esc(p.app || "the app")}</b>: ${path.map((x) => esc(x)).join(" › ")}${p.set ? ` › set <b>${esc(p.set)}</b>` : ""}.` };
    },

    wifi(p) {
      const net = p.network || "your Wi-Fi";
      let body = `<rect class="ph-body" x="80" y="4" width="160" height="150" rx="18"/>`
        + `<rect class="ph-bar" x="80" y="4" width="160" height="34" rx="18"/><rect class="ph-bar" x="80" y="22" width="160" height="16"/>`
        + `<text class="ph-app" x="160" y="26" text-anchor="middle">Wi-Fi</text>`;
      const fan = (x, y) => `<path class="ph-fan" d="M${x - 8} ${y - 2}a11 11 0 0 1 16 0M${x - 5} ${y + 2}a6 6 0 0 1 10 0"/><circle class="ph-dot" cx="${x}" cy="${y + 6}" r="1.6"/>`;
      [[50, false], [84, true], [118, false]].forEach(([y, hit]) => {
        body += `<g class="ph-row${hit ? " hit" : ""}"><rect x="90" y="${y}" width="140" height="28" rx="7"/>`
          + (hit ? `<text x="100" y="${y + 18}">${esc(cut(net, 15))}</text><text class="ph-join" x="222" y="${y + 18}" text-anchor="end">Join</text>`
            : `<rect class="ph-blur" x="100" y="${y + 11}" width="${hit ? 0 : 70}" height="7" rx="3.5"/>${fan(214, y + 12)}`) + "</g>";
      });
      return { svg: svg(160, body, `Join ${net}`),
        cap: `On <b>${esc(p.device || "your device")}</b>, open Wi-Fi settings and join <b>${esc(net)}</b>.` };
    },

    place(p) {
      let body = `<path class="pl-house" d="M14 40 L160 8 L306 40 V150 H14 Z"/><path class="pl-wall" d="M160 40 V82 M160 112 V150"/>`;
      if (p.near) body += dev(72, 98, p.near, { w: 58, h: 28 });
      body += dev(272, 74, null, { kind: kindOf(p.device), w: 48, h: 22, dim: true })
        + `<path class="pl-move" d="M262 90 C258 104 250 110 242 112"/><path class="pl-head" d="M250 106l-9 6 9 4"/>`
        + dev(208, 112, null, { kind: kindOf(p.device), w: 58, h: 28, hl: true })
        + `<text class="pd-name" x="208" y="142" text-anchor="middle">${esc(cut(p.device || "", 18))}</text>`;
      return { svg: svg(158, body, `Move ${p.device || ""}`),
        cap: `Move <b>${esc(p.device || "it")}</b>${p.hint ? ": " + esc(p.hint) : ""}.` };
    },
  };

  function picture(p, o) {
    const fn = PICS[p && p.type];
    if (!fn) return "";
    try {
      const r = fn(p, o || {});
      return `<figure class="ans-pic pic-${esc(p.type)}">${r.svg}<figcaption>${r.cap}</figcaption></figure>`;
    } catch (err) { return ""; }
  }

  // ---------- the answer ----------
  const KIND = [
    [/^(in short|summary|short answer|tl;?dr|bottom line)/i, "short"],
    [/^(do this|what to do|steps|next steps|try this)/i, "steps"],
    [/^why/i, "why"],
  ];

  function render(text, pictures, opts) {
    opts = opts || {};
    const pics = {};
    (Array.isArray(pictures) ? pictures : []).forEach((p) => { if (p && p.step && !pics[p.step]) pics[p.step] = p; });
    const secs = [{ title: null, kind: "intro", blocks: [] }];
    for (const b of blocks(text)) {
      if (b.t === "h" && b.level <= 2) {
        const k = KIND.find(([re]) => re.test(b.text.trim()));
        secs.push({ title: b.text, kind: k ? k[1] : "other", blocks: [] });
      } else secs[secs.length - 1].blocks.push(b);
    }
    const structured = secs.some((s) => s.kind === "steps" || s.kind === "short");
    const used = new Set();
    let html = "";
    for (const s of secs) {
      if (!s.blocks.length) continue;
      const body = s.blocks.map(blockHtml).join("");
      if (s.kind === "intro") html += `<div class="ans-text">${body}</div>`;
      else if (s.kind === "short") html += `<div class="ans-short">${s.blocks.map((b) => b.t === "p" ? inline(b.text) : blockHtml(b)).join(" ")}</div>`;
      else if (s.kind === "steps") {
        html += `<section class="ans-steps"><h3 class="ans-h">${inline(s.title)}</h3>`;
        let listDone = false;
        for (const b of s.blocks) {
          if (b.t === "ol" && !listDone) {
            listDone = true;
            html += `<ol class="ans-list">` + b.items.map((it, i) => {
              const n = i + 1, m = it.text.match(/^\*\*(.+?)\*\*[:.]?\s*(.*)$/);
              const title = m ? m[1] : "", rest = m ? m[2] : it.text;
              const key = opts.id ? `${opts.id}:${n}` : "";
              const done = key && store.get(key);
              if (pics[n]) used.add(n);
              return `<li class="ans-step${done ? " done" : ""}">`
                + `<button type="button" class="ans-num" data-ans-key="${esc(key)}" aria-pressed="${done ? "true" : "false"}" title="Mark step ${n} done">${n}</button>`
                + `<div class="ans-step-body">${title ? `<div class="ans-step-t">${inline(title)}</div>` : ""}`
                + (rest ? `<div class="ans-step-d">${inline(rest)}</div>` : "")
                + (it.sub.length ? `<ul>${it.sub.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` : "")
                + (pics[n] ? picture(pics[n], opts) : "") + `</div></li>`;
            }).join("") + `</ol>`;
          } else html += `<div class="ans-text">${blockHtml(b)}</div>`;
        }
        html += `</section>`;
      } else if (structured) {
        const n = s.blocks.reduce((k, b) => k + (b.items ? b.items.length : 0), 0);
        html += `<details class="ans-more ans-${s.kind}"><summary><span>${inline(s.title)}</span>`
          + `${n ? `<span class="ans-count">${n}</span>` : ""}</summary><div class="ans-text">${body}</div></details>`;
      } else html += `<h3 class="ans-h">${inline(s.title)}</h3><div class="ans-text">${body}</div>`;
    }
    const left = Object.keys(pics).filter((n) => !used.has(+n)).map((n) => picture(pics[n], opts)).join("");
    if (left) html += `<div class="ans-pics">${left}</div>`;
    return `<div class="ans">${html}</div>`;
  }

  // Ticked steps, per browser (best effort: private windows may refuse storage).
  const store = {
    get(k) { try { return localStorage.getItem("ansDone:" + k) === "1"; } catch (e) { return false; } },
    set(k, v) { try { v ? localStorage.setItem("ansDone:" + k, "1") : localStorage.removeItem("ansDone:" + k); } catch (e) { /* ignore */ } },
  };
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".ans-num");
    if (!b) return;
    const li = b.closest(".ans-step"), on = !li.classList.contains("done");
    li.classList.toggle("done", on);
    b.setAttribute("aria-pressed", String(on));
    if (b.dataset.ansKey) store.set(b.dataset.ansKey, on);
  });

  // ---------- styles (both pages define --fg, --muted, --line, --card, --accent, --ok, --bad, --warn) ----------
  const CSS = `
.ans { --a-soft: var(--pill, var(--chip, #eef0f3)); font-size: 1rem; line-height: 1.6; max-width: 68ch; }
.ans p { margin: .45em 0; }
.ans ul, .ans ol { margin: .35em 0; padding-left: 1.25em; }
.ans li { margin: .3em 0; }
.ans li::marker { color: var(--muted); }
.ans strong { font-weight: 650; }
.ans code { font: .88em ui-monospace, Consolas, monospace; background: var(--a-soft); padding: .05em .35em; border-radius: 4px; }
.ans blockquote { margin: .5em 0; padding: .2em .8em; border-left: 3px solid var(--line); color: var(--muted); }
.ans a { color: var(--accent); }
.ans-short { font-size: 1.08rem; line-height: 1.5; font-weight: 500; padding: 12px 14px; margin: 0 0 14px;
  border-radius: 12px; background: color-mix(in srgb, var(--accent) 9%, var(--card)); border-left: 4px solid var(--accent); }
.ans-h { font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; margin: 14px 0 6px; }
.ans-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.ans-step { display: flex; gap: 12px; align-items: flex-start; margin: 0; padding: 12px; border: 1px solid var(--line);
  border-radius: 12px; background: var(--card); transition: opacity .2s; }
.ans-num { flex: none; width: 30px; height: 30px; padding: 0; margin: 0; border-radius: 50%; border: 2px solid var(--accent);
  background: var(--card); color: var(--accent); font: 700 .95rem/1 system-ui, sans-serif; cursor: pointer; display: grid; place-items: center; }
.ans-num:hover { background: color-mix(in srgb, var(--accent) 12%, var(--card)); }
.ans-step.done { opacity: .55; }
.ans-step.done .ans-num { background: var(--ok); border-color: var(--ok); color: var(--card); font-size: 0; }
.ans-step.done .ans-num::after { content: "✓"; font-size: 1rem; }
.ans-step.done .ans-step-t { text-decoration: line-through; }
.ans-step-body { min-width: 0; flex: 1; padding-top: 3px; }
.ans-step-t { font-weight: 650; line-height: 1.35; }
.ans-step-d { color: var(--fg); margin-top: 2px; }
.ans-more { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 8px; }
.ans-more > summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 8px;
  font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; padding: 4px 0; }
.ans-more > summary::-webkit-details-marker { display: none; }
.ans-more > summary::before { content: "›"; font-size: 1.1rem; line-height: 1; transition: transform .15s; }
.ans-more[open] > summary::before { transform: rotate(90deg); }
.ans-count { background: var(--a-soft); border-radius: 999px; padding: 0 7px; font-size: .72rem; letter-spacing: 0; }
.ans-more .ans-text { padding-top: 2px; }
.ans-table { overflow-x: auto; margin: .5em 0; }
.ans-table table { border-collapse: collapse; font-size: .9em; width: 100%; }
.ans-table th, .ans-table td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.ans-table th { color: var(--muted); font-weight: 600; }
.ans-pic { margin: 10px 0 2px; padding: 10px; border-radius: 10px; background: var(--a-soft); }
.ans-pic svg { display: block; width: 100%; max-width: 340px; height: auto; margin: 0 auto; overflow: visible; }
.ans-pic figcaption { font-size: .86rem; color: var(--muted); margin-top: 6px; text-align: center; line-height: 1.4; }
.ans-pic figcaption b { color: var(--fg); font-weight: 600; }
.ans-pics .ans-pic { margin-top: 12px; }
.ans-pic text { font: 600 11.5px system-ui, -apple-system, "Segoe UI", sans-serif; fill: var(--fg); }
.ans-pic .pd-name { font-weight: 500; font-size: 11.5px; fill: var(--muted); }
.ans-pic .pd-body { fill: var(--card); stroke: var(--fg); stroke-width: 1.6; }
.ans-pic .pd-mark { fill: var(--muted); } .ans-pic .pd-mark-s { stroke: var(--fg); stroke-width: 1.8; fill: none; stroke-linecap: round; }
.ans-pic .pd-led { fill: var(--muted); } .ans-pic .pd-led.on, .ans-pic .hl .pd-led { fill: var(--ok); }
.ans-pic .pd.dim { opacity: .4; }
.ans-pic .pd.hl .pd-body { stroke: var(--ok); stroke-width: 2.4; }
.ans-pic .pc-new { fill: none; stroke: var(--ok); stroke-width: 4; stroke-linecap: round; }
.ans-pic .pc-old { fill: none; stroke: var(--bad); stroke-width: 3; stroke-dasharray: 6 6; opacity: .7; stroke-linecap: round; }
.ans-pic .pbadge circle { stroke: var(--card); stroke-width: 2; }
.ans-pic .pbadge text { fill: #fff; font-size: 13px; font-weight: 700; }
.ans-pic .pbadge.ok circle { fill: var(--ok); } .ans-pic .pbadge.bad circle { fill: var(--bad); }
.ans-pic .ptag rect { fill: var(--card); stroke: var(--line); }
.ans-pic .ptag text { font-size: 10.5px; }
.ans-pic .ptag.ok rect { stroke: var(--ok); } .ans-pic .ptag.ok text { fill: var(--ok); }
.ans-pic .ptag.dim { opacity: .5; }
.ans-pic .pp-case { fill: #2b3036; }
.ans-pic .pp-sock { fill: #15181c; stroke: #6b7480; stroke-width: 1.6; }
.ans-pic .pp-sock.ghost { opacity: .45; }
.ans-pic .pp-sock.hit { stroke: #4ade80; stroke-width: 3; filter: drop-shadow(0 0 4px rgba(74,222,128,.7)); }
.ans-pic .pp-lab { fill: #c9cfd6; font-size: 10px; font-weight: 500; } .ans-pic .pp-lab.hit { fill: #4ade80; font-weight: 700; }
.ans-pic .pp-arrow { stroke: var(--ok); stroke-width: 3; fill: none; stroke-linecap: round; stroke-linejoin: round; }
.ans-pic .pr-sock { fill: var(--card); stroke: var(--fg); stroke-width: 1.6; }
.ans-pic .pr-slot { stroke: var(--fg); stroke-width: 2.4; stroke-linecap: round; }
.ans-pic .pr-plug rect { fill: var(--fg); } .ans-pic .pr-plug path { stroke: var(--fg); stroke-width: 2.4; fill: none; stroke-linecap: round; }
.ans-pic .pr-plug.in rect { fill: var(--ok); } .ans-pic .pr-plug.in path { stroke: var(--ok); }
.ans-pic .pr-gap { stroke: var(--bad); stroke-width: 2.2; stroke-linecap: round; }
.ans-pic .pr-clock { fill: var(--card); stroke: var(--accent); stroke-width: 2.4; }
.ans-pic .pr-hand { stroke: var(--accent); stroke-width: 2.4; fill: none; stroke-linecap: round; }
.ans-pic .pr-arrow { stroke: var(--muted); stroke-width: 1.8; fill: none; stroke-linecap: round; stroke-linejoin: round; }
.ans-pic .pr-t { font-size: 11px; }
.ans-pic .ph-body { fill: var(--card); stroke: var(--fg); stroke-width: 1.6; }
.ans-pic .ph-bar { fill: var(--accent); }
.ans-pic .ph-app { fill: #fff; font-size: 11.5px; }
.ans-pic .ph-row rect { fill: var(--a-soft); }
.ans-pic .ph-row.hit rect { fill: color-mix(in srgb, var(--ok) 18%, var(--card)); stroke: var(--ok); stroke-width: 2; }
.ans-pic .ph-row text { font-weight: 500; font-size: 11px; }
.ans-pic .ph-row.hit text { font-weight: 700; }
.ans-pic .ph-num { fill: var(--accent); } .ans-pic .ph-numt { fill: #fff; font-size: 9.5px; font-weight: 700; }
.ans-pic .ph-chev { stroke: var(--muted); stroke-width: 1.8; fill: none; stroke-linecap: round; }
.ans-pic .ph-join { fill: var(--ok); font-weight: 700; }
.ans-pic .ph-blur { fill: var(--line); }
.ans-pic .ph-fan { stroke: var(--muted); stroke-width: 1.6; fill: none; stroke-linecap: round; } .ans-pic .ph-dot { fill: var(--muted); }
.ans-pic .pl-house { fill: none; stroke: var(--muted); stroke-width: 2; stroke-linejoin: round; }
.ans-pic .pl-wall { stroke: var(--muted); stroke-width: 4; }
.ans-pic .pl-move { fill: none; stroke: var(--ok); stroke-width: 2.4; stroke-dasharray: 5 4; }
.ans-pic .pl-head { fill: none; stroke: var(--ok); stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
@media (prefers-reduced-motion: reduce) { .ans-step, .ans-more > summary::before { transition: none; } }
`;
  if (!document.getElementById("ans-css")) {
    const st = document.createElement("style");
    st.id = "ans-css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  root.SnifferAnswer = { render, picture, blocks };
})(window);
