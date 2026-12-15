# Tenet marketing website

A single static page (`index.html`, images inlined). No build step.

- **Hosting:** its own Vercel project, with **Root Directory** set to `website` and Framework Preset **Other**. The prototype project at the repo root is unaffected.
- **Demo video:** the "Watch the demo" card becomes an inline Loom player on any `https://` address that isn't a Claude preview.
- **Placeholders:** anything marked `class="draft"` (logo row, pilot quote, accreditation badges, "Check before publishing" notes, template notes, company number) is hidden on the public site. Add `?drafts` to the URL to see them.
- **Search engines:** `<meta name="robots" content="noindex">` keeps the free vercel.app address out of Google. Remove it once the real domain is set up.
- **Contact form:** not connected yet. Submitting shows a "nothing was sent" message.
