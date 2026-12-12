# BlazorTerm

An interactive, iTerm-inspired personal portfolio built with Blazor and .NET 11. The interface uses a Powerlevel10k-style prompt to present professional experience, projects, open-source contributions, and contact information as terminal commands.

## Features

- Interactive Server rendering with persisted circuit state
- Static, semantic resume, project, timeline, and contact routes
- Command history, aliases, typo suggestions, and tab completion
- Quoted command parsing, composable pipelines, and `grep`, `head`, `tail`, `wc`, `sort`, and `uniq` filters
- Real OpenTelemetry command traces rendered as responsive terminal waterfalls
- Content-backed virtual filesystem with persistent working directory and path completion
- Powerlevel10k-inspired prompt and responsive iTerm-style interface
- Project case studies with terminal architecture diagrams
- GitHub projects and verified open-source contributions
- Terminal-formatted resume, career timeline, and technology stack
- Custom reconnect and circuit-resume experience
- OpenTelemetry request tracing and runtime/application metrics over OTLP
- Mobile layout and reduced-motion support
- Playwright coverage for terminal keyboard input and command execution
- Automated WCAG 2.1 AA checks with axe-core
- ANSI resume output for terminal HTTP clients and an `/llms.txt` endpoint
- Live circuit, uptime, and request-latency telemetry in the terminal
- Optional sanitized Kubernetes and Strava integrations with bounded caching and fail-closed output
- Six persisted terminal themes, a tiny Vim mode, and accessible ASCII charts
- CDN-ready cache policies for circuit-free portfolio routes
- Host-aware static resume output for the `tommyb.dev` apex domain

## Commands

Run `help` in the terminal to discover the full command set. Useful starting points include:

```text
neofetch
tour
man tom
man grep
resume
stack
timeline
projects
project service-bus-explorer
contributions
github
contact
```

### Workstation

Use `Ctrl+K` to find a command or `Ctrl+R` to search the current console's history. Try `demo otel-tracing-demo` for a simulated message flow, then `infra` or `dashboard` for real application measurements. `top` is an alias for `dashboard`. A new command folds the previous interactive result into a text summary. Use a split pane to keep a live view open alongside another command.

`journey`, `now`, `uses`, `stats`, `year`, `homelab` and `changelog` explore the portfolio. Try `ls -a`, `arcade`, `matrix`, `achievement` or `theme crt` for extras.

Use `Ctrl+Alt+T` to open a tab, `Ctrl+Alt+W` to close one, and `Ctrl+Alt+Left/Right` to switch. `Ctrl+\` splits the current tab; `Ctrl+Alt+P` toggles the resume/map preview. Layout is saved locally. Direct `?cmd=` links open in a single pane so the requested output is visible.

The installable app offers offline reading of `/resume` and `/projects` after the service worker finishes installation. The terminal itself needs a live connection. Bump `CACHE_VERSION` in `wwwroot/sw.js` when changing bundled offline assets. See [the rollout plan](WORKSTATION-PLAN.md) for integration and release checks.

## Run Locally

Install the [.NET 11 SDK](https://dotnet.microsoft.com/download/dotnet/11.0), then run:

```shell
dotnet run
```

Open the URL shown in the terminal. The project uses Blazor Interactive Server rendering, so WebSocket support is required when hosting it behind a proxy.

Run the server-side and browser tests with:

```shell
dotnet test BlazorTerm.slnx
npm ci
npx playwright install chromium
npm run test:e2e
```

## Container

Commits to `main` publish a container image to GitHub Container Registry. Pull and run the latest image with:

```shell
docker run --rm -p 8080:8080 ghcr.io/tombiddulph/blazorterm:latest
```

Pull requests build the image without publishing it. Version tags matching `v*` also produce matching container tags.

## Configuration

For a public reverse-proxy deployment, enforce HTTPS at the edge. Set
`PublicHttpsRedirectHost` to the public terminal hostname to enable an origin
fallback when the trusted proxy supplies the original scheme. Leave it unset
for local HTTP. The app bounds terminal history and output, and older
disconnected sessions may need to start a new circuit after reconnecting.

### Optional cluster metrics

The public terminal does not need Kubernetes credentials. In the web process, leave `MetricsPublisher__Enabled` off and set `ClusterSnapshot__Url` to the internal publisher's `/snapshot` URL. Without it the dashboard still shows application telemetry. Direct Kubernetes API access and the old `Kubernetes__Enabled` setting have been retired.

Run the same image separately with `MetricsPublisher__Enabled=true` and `MetricsPublisher__PrometheusUrl` set to the internal Prometheus base URL. This mode serves only `/healthz` and `/snapshot`. The publisher collects every minute, the web service reads every 20 seconds, and both expire observations after three minutes. Keep the publisher internal and restrict network access as described in [the rollout plan](CLUSTER-METRICS-PLAN.md).

Structured personal content, project details, and external links are defined in `TerminalContent.cs`. `TerminalFormatter.cs` renders that model for the shell, while the components under `Components/Portfolio` render the same content as semantic HTML. Terminal behavior is implemented in `Components/TerminalConsole.razor`, with browser-side keyboard handling in `wwwroot/terminal.js`.

## Inspiration

The terminal interaction concept was inspired by [Clark DuVall's jsterm](https://github.com/clarkduvall/jsterm). This project is an original Blazor and C# implementation with its own interface and command system.
