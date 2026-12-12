# BlazorTerm workstation rollout

Goal: let visitors try Tom's work within a few seconds, explore the system serving it, and keep a familiar shell available throughout.

## Platform baseline — .NET 11 upgrade

- [x] Confirm the application and test projects target `net11.0`, CI installs `11.0.x`, and Docker uses the .NET 11 SDK and ASP.NET runtime.
- [x] Align local setup instructions, `neofetch` and hosting output with the runtime.
- [x] Verify the integrated workstation with .NET 11 Release tests, browser checks and a Release publish (126 .NET tests, 51 Playwright tests, local publish successful).

## 1. First impressions

- **Visual design:** keep the first boot skippable, honour reduced motion, shorten repeat visits, and introduce a responsive identity banner with direct links to projects, infrastructure and the resume. Add CRT styling alongside existing themes.
- **Input:** add local suggestions, command search (`Ctrl+K`), reverse history (`Ctrl+R`) and mobile controls. Keep normal typing local and preserve Tab, Vim and pipeline completion.
- **Shell integration:** centralise documentation and completion in `CommandCatalog`. Show measured command time and exit status; keep direct links and plain-text output usable.

## 2. Engineering showcase

- **Live panels:** `infra` and `dashboard` use application measurements and the existing sanitised Kubernetes reader. Label missing signals; don't infer traffic paths or attribute global request latency to an individual visitor.
- **Project playgrounds:** `demo [project]` opens a labelled simulation. Start with message fan-out, failure, recovery and trace inspection. Keep simulation state separate from live infrastructure.
- **Discovery:** career, tools, activity, changelog, hidden interactions and a small arcade game. Use portfolio records and supported activity data. No fabricated personal statistics.

## 3. Desktop and mobile

- **Workspace:** bound the number of tabs/panes, isolate input, history and current directories, support split sizing and fullscreen, restore layout, and support touch navigation.
- **Offline:** installable web app with a public offline reading experience. Keep server circuits, telemetry and user commands out of the offline cache.
- **Integration:** render at most one interactive result per console. Retain text summaries in scrollback and pipelines. Dispose live subscriptions when the result is replaced.

## Release checks

1. Build and run the solution tests in Release, including catalog, static routes and command query tests.
2. Run Playwright against Release: keyboard, accessibility, responsive layout and new command workflows. Check pane isolation, failed simulation recovery and offline fallback.
3. Check a deployment with optional live integrations enabled before advertising cluster-specific features. End-to-end proxy hops, replica attribution, combined GitHub/activity history and cross-device session sync need evidence or additional data sources before release.
