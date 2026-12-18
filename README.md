# AI Toolkit plugin

Standalone OpenCode V2 plugin targeting the 2.5.1 plugin API. The npm package
contains the Toolkit's managed agents, not a skill catalog. The package is not
published yet; there is no default catalog download.

After the npm release, install the published plugin globally in OpenCode with:

```sh
opencode plugin add ai-toolkit-plugin
```

Alternatively, OpenCode can load the published package from its `plugins`
configuration. Neither option installs a catalog.

Configure a catalog using OpenCode's `plugins` option:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{
    "package": "ai-toolkit-plugin",
    "options": {
      "catalog": { "path": "/absolute/path/to/catalog" }
    }
  }]
}
```

For an existing Toolkit checkout, explicitly select its legacy layout instead:
`"catalog": { "path": "/absolute/path/to/ai-toolkit", "legacy": true }`.
Legacy checkouts use catalog ID `ai-toolkit` and default profile `minimal`.
Without a catalog the plugin remains active, and `/toolkit` explains how to
configure one. It does not download anything by default.

Remote catalogs must be pinned public GitHub release ZIP assets:
`"catalog": { "id": "example", "url": "https://github.com/owner/repo/releases/download/tag/catalog.zip", "sha256": "<64 hex digits>" }`.
The server caches validated releases under its user cache, separated by
location; a verified last-good release can be used if an update fails, with a
warning in the Toolkit dialog.

See the [catalog authoring and publication guide](https://github.com/5pHiNxX/ai-toolkit-plugin/blob/main/docs/catalog.md)
for a complete small example, validation, archive layout and trust boundaries.

## Selections and agents

`/toolkit` manages profiles, skillsets, skills, exclusions and agents. Skill and
agent IDs already owned by another source are not overwritten. Project export
is explicit and guarded against overwrites and external changes.

The existing per-location `selection` and `disabledAgents` storage keys remain
unchanged for the `ai-toolkit` catalog. Other catalog IDs use separate
selection keys; switching IDs does not merge or delete selections. Existing
project selection files without `catalogId` belong to `ai-toolkit`. Exports
for other IDs include `catalogId` and refuse to load against a different
catalog; use a different project selection file or deliberately migrate it
after reviewing the IDs. No automatic rewriting occurs during migration.

For conservative compatibility, bundled agents are **not** registered by
default. To opt in for the whole OpenCode server process, set the trusted
server environment variable `AI_TOOLKIT_REGISTER_AGENTS=1` before starting
that process. This can recreate an absent agent even if a native configuration
disabled that ID: inspect native disabled entries before opting in. The SDK
registry does not expose a reliable disabled-agent ownership signal.
The plugin never modifies or removes an existing agent, even one whose prompt
matches an older Toolkit definition; such IDs are shown as conflicts and remain
under native configuration control. Runtime-created definitions retain the
SDK's base permissions and append Toolkit agent rules. They do not
change the global default agent or write global configuration. Bundled agents
do not specify a model, provider, or variant, and the plugin does not route
session models. Choose models using OpenCode's native controls and configuration;
existing agent model settings remain under native configuration control.

If you opt into the bundled Orchestrator and want it to delegate to the
built-in `build` agent, configure `build` for both primary and subagent use;
it is primary-only by default. Manually merge the following into your OpenCode
configuration after reviewing existing settings. The plugin never writes it.

```json
{
  "agents": {
    "build": { "mode": "all" }
  }
}
```

To migrate legacy native agents without silent changes, keep using the legacy
plugin until you are ready. Alternatively, first back up only definitions you
have identified as your own Toolkit-managed agents, then remove those known
definitions from your native configuration before explicitly enabling bundled
runtime agents. Do not remove unrelated or uncertain definitions. Review native
disabled entries and saved Toolkit agent toggles. The plugin does not
perform this migration for you.

The SDK's `Agent.Info.default` includes broad base permissions.
Global configuration rules are normally merged for native agents, but the
effective global-rule merge for plugin-created agents has not been verified.
Do not opt into runtime-created agents where that uncertainty could bypass
your intended restrictions; use native agent definitions and permissions
instead until verified.

Catalog and saved-selection errors are shown in `/toolkit`; skills and project
export are disabled until the underlying issue is corrected and the plugin is
reloaded. Existing selections are not overwritten. Project export performs
directory and file checks and uses atomic replacement for updates where the
filesystem supports it. Concurrent hostile filesystem changes cannot be
completely excluded on every platform; avoid exporting into untrusted,
concurrently modified project directories.

## Source licensing

The upstream v3.6.0 package metadata states ISC, but its source checkout has no
license file. Distribution rights and a complete license notice must be
confirmed before publishing this extracted package.
