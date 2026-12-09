# open-capture

Record UI changes into PR-ready demo videos and Before/After screenshots, from your coding agent.

## Requirements

- Node.js 22+
- `ffmpeg` and `ffprobe` on `PATH`
- Playwright and Chromium, for browser recording (`npx playwright install chromium`)

## Install

### Claude Code

```bash
claude plugin marketplace add juancruzrossi/open-capture
claude plugin install open-capture@open-capture
```

Run `/reload-plugins` or restart Claude Code.

### Codex

```bash
codex plugin marketplace add juancruzrossi/open-capture
codex plugin add open-capture@open-capture
```

Start a new Codex session.

### OpenCode

```bash
git clone https://github.com/juancruzrossi/open-capture
```

Add the plugin directory, as an absolute path, to `~/.config/opencode/opencode.jsonc`:

```json
{ "plugins": ["/path/to/open-capture/.opencode/plugins"] }
```

Restart OpenCode.

## Usage

Ask your agent, for example:

> Record a short demo of the login change on localhost:3000 and add it to the PR.

## License

MIT
