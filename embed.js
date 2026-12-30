/* Puts the enquiry form on a firm's own website. Paste where the form should appear:

     <div id="tenet-intake"></div>
     <script src="https://YOUR-DEPLOYMENT/embed.js" async
             data-privacy-url="https://www.yourfirm.co.uk/privacy"
             data-accent="#1d3557"></script>

   Optional: data-lang="cy" to open in Welsh; data-target="#some-id" to use another element.
   Without the <div>, the form goes where the script tag is.

   The form runs in a frame served from the deployment, so it can't clash with the firm's own
   styles or scripts, and the firm's site needs no changes beyond these lines. The frame grows
   to fit the form. Nothing here sets cookies or loads anything from a third party. */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var origin = new URL(script.src).origin;
  var d = script.dataset || {};
  var target = (d.target && document.querySelector(d.target)) || document.getElementById("tenet-intake");
  if (!target) { target = document.createElement("div"); script.parentNode.insertBefore(target, script); }

  var q = new URLSearchParams();
  if (d.lang === "cy") q.set("lang", "cy");
  if (d.privacyUrl) q.set("privacy", d.privacyUrl);
  if (d.accent) q.set("accent", d.accent);

  var frame = document.createElement("iframe");
  frame.src = origin + "/embed.html" + (q.toString() ? "?" + q.toString() : "");
  frame.title = "Enquiry form";
  frame.loading = "lazy";
  frame.style.cssText = "width:100%;border:0;display:block;min-height:560px;background:transparent;";
  frame.setAttribute("allowtransparency", "true");
  target.appendChild(frame);

  window.addEventListener("message", function (e) {
    if (e.origin !== origin || e.source !== frame.contentWindow || !e.data) return;
    if (e.data.type === "tenet-intake:height" && e.data.height > 0) { frame.style.minHeight = "0"; frame.style.height = Math.ceil(e.data.height) + 2 + "px"; }
    if (e.data.type === "tenet-intake:submitted") {
      // For the firm's analytics, if it has any: a plain DOM event on the target element.
      target.dispatchEvent(new CustomEvent("tenet-intake:submitted", { bubbles: true }));
    }
  });
})();
