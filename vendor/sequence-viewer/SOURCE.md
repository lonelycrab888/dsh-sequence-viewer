# Upstream runtime

The vendor sources come from OpenAI's Biological Sequence & Alignment Viewer
0.1.53 marketplace bundle. The source copies are unmodified. The build script
`scripts/patch-viewer.mjs` stages the CSS and patches the browser bundle to
honor fixed wrapping and bound per-line feature tracks. The generated server
and browser bundle also share a private command that flushes a source-bound
checkpoint before relocating a viewer. The renderer uses bounded
long polling to receive commands from the server queue. The DSH host
checks for live polls and releases pending commands on generation-bound detach.
At build time, `scripts/patch-interface.mjs` embeds `src/viewer-ui.jsx`
using the runtime's React instance. The DSH header, quick controls and
selection indicators reuse the viewer's state. `scripts/viewer-labels.mjs`
localizes common interface labels and `src/viewer.css` supplies the embedded
theme and responsive layouts. These changes leave the vendored dist files intact.
The OpenAI copyright and license and the bundled dependency notices are
included. OpenAI telemetry is disabled by using a local no-op logger.
