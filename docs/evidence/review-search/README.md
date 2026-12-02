# Review search by ID

The View search accepts an exact Gerrit number, with or without `#`, a full
Gerrit compound ID, or a full Change-Id or prefix. ID matching ignores case
and leading or trailing spaces. Title search and author filters still apply.
Search filters the current tab's loaded reviews. Related branches stay on
the same card.

The paired `review-search-light.mp4` and `review-search-dark.mp4` recordings
show real X11 pointer and keyboard input in the built Linux Electron renderer.
Gerrit responses are simulated, with no saved credentials or live server.
Both recordings use the same data, window size, starting state and actions.
The PNG pair shows the final prefix search result.

The interaction check covers exact numeric matching against a longer number,
`#` numbers, full and mixed-case abbreviated Change-Ids, a compound ID, and
an unknown ID. Unit checks also cover author restrictions and responses that
omit `change_id`. Windows and macOS were not tested.

To build and repeat the capture:

```sh
pnpm build
SEARCH_RECORDINGS=1 xvfb-run -a -s '-screen 0 1280x960x24' \
  node_modules/.bin/electron --no-sandbox test/review-search-ui.cjs
```

The sandbox flag applies only to this isolated Xvfb check. Omit
`SEARCH_RECORDINGS=1` to run the interaction check without video capture.
