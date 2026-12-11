# Visual evidence requirements

- Produce image or video evidence only when the change involves a workflow
  change, a UI change, or another change that can be meaningfully demonstrated
  with a screenshot or video. Include the evidence in the final response,
  showing the resulting behavior or verified outcome rather than just the edited
  code.
- For changes that cannot be meaningfully demonstrated visually (such as
  documentation, CI/build configuration, or purely internal refactors with no
  user-visible workflow or UI change), visual evidence is not required; use
  tests and other verification appropriate to the change instead.
- When visual evidence is required, plan how to capture it before making the
  change. Run the changed workflow, capture the result, and inspect the artifact
  before sharing it. Choose the format that best demonstrates the change worked.
- Use screenshots for static results such as layout, styling, text, or a new
  setting. Use video when the sequence, timing, or transition matters, such as
  clicking a tray icon, navigating, hiding/restoring a window, or opening a menu.
  Include both formats only when they demonstrate different relevant aspects.
- For videos, use the `record-actions` skill. Keep the pointer visible, move it
  to each target, and hover for about two seconds before clicking. Pause on the
  result and use brief captions so a person can understand each action. Prefer
  visible clicks; explain any keyboard shortcuts before using them.
- Capture UI evidence in both light and dark mode. Screenshots must use the
  same view, data, and scroll position. Videos must demonstrate the same
  workflow with comparable framing, data, starting state, and pacing.
- Inspect both versions for readability, layout issues, and whether they clearly
  demonstrate the claimed result before sharing them.
- Show or link both versions in chat and label the mode. Save paired artifacts
  with `-light` and `-dark` filename suffixes before the extension.
- Use real input actions for behavioral proof. State when data or events are
  simulated and which platform was tested. If capture is blocked, report the
  specific limitation and the verification performed instead of claiming proof.
  Try to resolve the capture limitation within the authorized scope. If it
  remains blocked, explicitly mark visual verification as incomplete; do not
  describe the change as fully verified.
