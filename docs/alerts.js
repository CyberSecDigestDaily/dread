"use strict";
/* Alerts, in Settings: which ones you want, and whether this device gets them. The messages come from worker/push.js by
   way of the browser's own push service, encrypted so only this browser can read them. Uses globals from app.js, account.js. */

const al = {data: null, err: "", busy: false, mine: null};
const ALERT_KINDS = [["leaving", "Leaving soon", "A film on your watchlist is about to leave a service you pay for"],
  ["arriving", "Just arrived", "A film on your watchlist has turned up on a service you pay for"],
  ["tonight", "Tonight’s plan", "What’s on, on nights you’ve planned"]];
const pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const rawB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function loadAlerts() {
  if (!acct.user) { al.data = null; renderAlerts(); return; }
  try {
    al.data = await api("GET", "/api/alerts");
    const reg = pushOK() ? await navigator.serviceWorker.getRegistration() : null, sub = reg && await reg.pushManager.getSubscription();
    al.mine = sub && al.data.devices.some(d => d.endpoint === sub.endpoint) ? sub : null;
    al.err = "";
  } catch (e) { al.err = e.message; }
  renderAlerts();
}
function renderAlerts() {
  const box = $("alertBox");
  if (!box) return;
  if (!acct.user) {
    box.innerHTML = `<p>One notification a day at most, around five in the afternoon, when something on your watchlist is leaving or has just arrived.</p>
      <p class="hint">Alerts need an account, so the Dread List knows what’s on your watchlist when it isn’t open.</p>
      <div class="btns left"><button type="button" class="btn" data-acct="auth">${isStandalone() ? "Sign in or create an account" : "Create an account or sign in"}</button></div>`;
    return;
  }
  const d = al.data, on = !!al.mine, ios = /iPhone|iPad/.test(navigator.userAgent);
  if (!d) { box.innerHTML = al.err ? `<p class="err">${esc(al.err)}</p>` : `<p class="hint">Loading…</p>`; return; }
  const others = d.devices.length - (on ? 1 : 0);
  const cant = inApp() ? "Alerts don’t work inside the iPhone app yet. Open dreadlist.co.uk in Safari, add it to your Home Screen, and switch them on there."
    : !pushOK() ? (ios ? "On an iPhone or iPad, tap Share, then Add to Home Screen. Open the Dread List from there and switch alerts on." : "This browser can’t show notifications.")
    : Notification.permission === "denied" ? "Notifications are blocked for this site. Allow them in your browser’s settings, then come back." : "";
  box.innerHTML = `<p>One notification a day at most, around five in the afternoon.</p>
    ${cant ? `<p class="note">${esc(cant)}</p>` : `<div class="group"><label class="sw"><span>Alerts on this device<small>${on ? "On" : "Off"}${others > 0 ? `. On for ${plural(others, "other device")}` : ""}</small></span><input type="checkbox" class="tog" id="alOn"${on ? " checked" : ""}${al.busy ? " disabled" : ""}></label></div>`}
    ${al.err ? `<p class="err">${esc(al.err)}</p>` : ""}
    ${on || others > 0 ? `<div class="group">${ALERT_KINDS.map(([k, l, t]) => `<label class="sw"><span>${l}<small>${t}${k === "leaving" && !isHome() ? ". Only the UK has leaving dates so far" : ""}</small></span><input type="checkbox" class="tog" data-alert="${k}"${d.on[k] ? " checked" : ""}></label>`).join("")}</div>
      <div class="btns left"><button type="button" class="btn ghost" id="alTry">Send me one now</button></div>` : ""}
    <p class="hint">Messages go through your browser’s own notification service, encrypted so it can’t read them. Switch them off here at any time.</p>`;
}
async function switchAlerts(on) {
  al.busy = true; al.err = "";
  renderAlerts();
  try {
    if (on) {
      if (await Notification.requestPermission() !== "granted") throw new Error("Your browser said no to notifications. Allow them for this site and try again.");
      const reg = await navigator.serviceWorker.ready;
      const old = await reg.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: keyBytes(al.data.key)});
      await api("POST", "/api/alerts/device", {endpoint: sub.endpoint, p256dh: rawB64(sub.getKey("p256dh")), auth: rawB64(sub.getKey("auth")),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone, cc: where.cc});
    } else if (al.mine) {
      await api("DELETE", "/api/alerts/device", {endpoint: al.mine.endpoint});
      await al.mine.unsubscribe();
    }
  } catch (e) { al.err = /AbortError|push service/i.test(String(e && e.name) + String(e && e.message)) ? "Your browser’s notification service didn’t answer. Try again in a moment." : e.message; }
  al.busy = false;
  const err = al.err;
  await loadAlerts();
  if (err) { al.err = err; renderAlerts(); }
}
/* Signing out on this device stops its alerts too. */
async function dropAlerts() {
  try {
    const reg = pushOK() ? await navigator.serviceWorker.getRegistration() : null, sub = reg && await reg.pushManager.getSubscription();
    if (!sub) return;
    await api("DELETE", "/api/alerts/device", {endpoint: sub.endpoint}).catch(() => {});
    await sub.unsubscribe();
  } catch (e) { /* nothing to drop */ }
  al.data = null; al.mine = null;
}
function wireAlerts() {
  $("settings").addEventListener("change", async e => {
    if (e.target.id === "alOn") switchAlerts(e.target.checked);
    else if (e.target.dataset.alert) {
      const on = Object.assign({}, al.data.on, {[e.target.dataset.alert]: e.target.checked ? 1 : 0});
      try { al.data.on = (await api("PUT", "/api/alerts", on)).on; } catch (err) { toast(err.message); renderAlerts(); }
    }
  });
  $("settings").addEventListener("click", async e => {
    if (e.target.id !== "alTry") return;
    e.target.disabled = true;
    try { await api("POST", "/api/alerts/try", {}); toast("On its way"); } catch (err) { toast(err.message); }
    e.target.disabled = false;
  });
}
document.addEventListener("DOMContentLoaded", wireAlerts, {once: true});
