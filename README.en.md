# Trace Radar CLI

[Русский](README.md) | English

`traceradar` is the command line for [Trace Radar](https://traceradar.ru) uptime monitoring: servers as code, pausing checks during a deploy, heartbeat signals from cron jobs, incidents, status pages, webhooks and calls. It uses the [public API](https://traceradar.ru/docs/api) with a project API key and has no runtime dependencies. Messages and `--help` are in Russian; use `--json` in scripts.

## Install

Node.js 22 or newer is required.

```bash
npm install -g @traceradar/cli
traceradar --version

# or without installing
npx -y @traceradar/cli servers list
```

Shell completion:

```bash
echo 'eval "$(traceradar completion bash)"' >> ~/.bashrc
echo 'eval "$(traceradar completion zsh)"' >> ~/.zshrc        # after compinit
traceradar completion fish > ~/.config/fish/completions/traceradar.fish
```

## Quick start

Create a key in the **API** section of your project, then:

```bash
traceradar login                 # hidden prompt, or: traceradar login < key.txt
traceradar whoami                # project, scopes, expiry
traceradar servers list
traceradar servers add https://shop.example.com --name "Shop" --ssl-check
```

A key belongs to one project, so there is no project flag. In CI set `TRACERADAR_API_KEY` instead of running `login`.

The API has no list of regions. Without `--region`, a new server gets the regions of the first server in the project.

## Servers as code

```bash
traceradar export -o traceradar.json
traceradar diff
traceradar apply
```

- Field names match the [API](https://traceradar.ru/docs/api/servers). Settings missing from the file are left alone.
- A server is matched by `id`, or by name if there is no `id`.
- `"$NAME"` reads an environment variable; write `$$…` for a string that starts with `$`.
- The whole file is validated before the first write. `apply` never deletes servers, and running it again continues after a failure.
- Passwords cannot be compared because the API does not return them. After changing one, run `apply --update-secrets`.

## Pause during a deploy

```bash
traceradar servers pause --all --json > paused.json
# … deploy …
traceradar servers resume --from paused.json
```

Only the servers paused by that `pause` are resumed. In CI, run the last step even if the deploy fails: `if: always()` in GitHub Actions, `after_script` in GitLab CI. Full examples are in the [Russian README](README.md#примеры-ci).

## Heartbeat

```cron
TRACERADAR_HEARTBEAT=https://hb.traceradar.ru/p/TOKEN
0 3 * * * /usr/local/bin/traceradar heartbeat run -- /usr/local/bin/backup.sh
```

`heartbeat run` sends a start signal, runs the command without a shell, sends its exit code and returns the same code. A failed signal is only a warning. No API key is needed.

## Commands

Every command has `--help`.

| Command | What it does |
|---|---|
| `traceradar login`, `logout`, `whoami` | manage the saved key |
| `traceradar servers list`, `servers get`, `servers add`, `servers update`, `servers delete` | servers |
| `traceradar servers pause`, `servers resume` | pause and resume checks |
| `traceradar servers report`, `servers incidents`, `servers regions` | uptime report, incident history, region IDs in use |
| `traceradar export`, `diff`, `apply` | servers as code |
| `traceradar heartbeat run`, `heartbeat ping`, `heartbeat start`, `heartbeat fail` | heartbeat signals |
| `traceradar incidents list`, `incidents get`, `incidents summary` | read incidents |
| `traceradar incidents comment`, `incidents assign`, `incidents false-positive`, `incidents postmortem`, `incidents resolve`, `incidents analyze`, `incidents delete` | work with incidents |
| `traceradar incidents screenshot` | save the page screenshot taken at failure |
| `traceradar status-pages list`, `status-pages get`, `status-pages publish`, `status-pages unpublish` | status pages |
| `traceradar status-pages reports list`, `status-pages reports get`, `status-pages reports create`, `status-pages reports add-update`, `status-pages reports update`, `status-pages reports delete` | incident and maintenance reports; `create` and `add-update` email subscribers unless `--no-notify` is set |
| `traceradar webhooks list`, `webhooks get`, `webhooks add`, `webhooks update`, `webhooks enable`, `webhooks disable`, `webhooks delete` | webhooks |
| `traceradar webhooks deliveries`, `webhooks retry` | delivery log |
| `traceradar notifications list`, `notifications enable`, `notifications disable`, `notifications rule` | channels and rules of the key creator |
| `traceradar calls list`, `calls log`, `calls settings`, `calls order`, `calls add`, `calls update`, `calls delete` | phone calls on outages |
| `traceradar activity` | project activity log |
| `traceradar api <METHOD> <path>` | any API request; body from `--data '{…}'`, `--data @file` or `--data -` |
| `traceradar completion` | completion script for bash, zsh or fish |

Common flags: `--json`, `--debug` (requests without the key), `--yes` (required to delete without a terminal), `--dry-run` (`servers add`, `servers update`, `apply`).

## Exit codes and variables

| Code | Meaning |
|---|---|
| `0` | success |
| `1` | API or network error, partial failure, cancelled |
| `2` | invalid arguments or file |
| `3` | API key is missing, invalid, expired or lacks a scope |

`heartbeat run` returns the exit code of your command.

| Variable | Meaning |
|---|---|
| `TRACERADAR_API_KEY` | API key; overrides the saved one |
| `TRACERADAR_API_URL` | API address; HTTPS only, HTTP is allowed for localhost |
| `TRACERADAR_HEARTBEAT` | signal address for `heartbeat` commands |
| `NO_COLOR` | disable colors |

## Security

The key is stored in `~/.config/traceradar/config.json` with mode `0600` (`%APPDATA%\traceradar` on Windows). It is never accepted as an argument or printed, and it is sent only to the API address, without following redirects. Report vulnerabilities to info@traceradar.ru, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
