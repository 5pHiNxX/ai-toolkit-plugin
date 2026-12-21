# AI Toolkit plugin

Standalone OpenCode V2 plugin targeting the 2.5.1 plugin API. The npm package
contains no agent definitions or skill catalog. The package is not published
yet; there is no default catalog download.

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

`/toolkit` manages profiles, skillsets, skills, exclusions and agents. Catalogs
may provide `agents/<id>.md` files with OpenCode V2 frontmatter and instructions;
see the [catalog guide](https://github.com/5pHiNxX/ai-toolkit-plugin/blob/main/docs/catalog.md). Catalog agents start unselected. The
dialog can enable or disable them immediately and choose an active, visible
primary-capable catalog agent as the location default. Choose **Use OpenCode
default** to stop overriding the native default. Existing sessions retain their
selected agents. Skill and agent IDs already owned by another source are not
overwritten. Project export is explicit and guarded against overwrites and
external changes.

The existing per-location `selection` storage key remains unchanged for the
`ai-toolkit` catalog's skills. An old `disabledAgents` key is left untouched
but is no longer read or migrated.
Catalog agent selections and default use separate per-location, per-catalog-ID
storage; a location includes its workspace ID when present. Switching IDs does
not merge or delete selections. Selections saved by earlier versions under a
directory-only key remain untouched; a workspace with an ID starts with its own
local agent selection, so select its agents again. Locations without a workspace
ID retain their existing key. Skill selections retain their existing keys. An
explicit project selection file is shared by locations using that directory and
overrides their local selections. Existing
project selection files without `catalogId` belong to `ai-toolkit`. Exports
for other IDs include `catalogId` and refuse to load against a different
catalog; use a different project selection file or deliberately migrate it
after reviewing the IDs. No automatic rewriting occurs during migration. Project
exports include catalog agent selections and their default; older project files
without these fields remain readable and use local agent selections until the
agent selection is explicitly changed. Missing or conflicting saved agent IDs
are preserved and reported rather than silently removed; they can be deselected
in `/toolkit` without changing native agents.

For conservative compatibility, runtime agents are **not** registered by
default. To opt in for the whole OpenCode server process, set the trusted
server environment variable `AI_TOOLKIT_REGISTER_AGENTS=1` before starting
that process. This can recreate an absent agent even if a native configuration
disabled that ID: inspect native disabled entries before opting in. The SDK
registry does not expose a reliable disabled-agent ownership signal.
The plugin never modifies or removes an existing agent, even one whose prompt
matches an older Toolkit definition; such IDs are shown as conflicts and remain
under native configuration control. Runtime-created definitions retain the
SDK's base permissions and append catalog agent rules. The default is applied
only to the current location's runtime registry, not written to global
configuration. Catalog definitions may specify models and variants, which are
preserved for subagent use; OpenCode stores a primary session's model separately.
Existing native agent model settings remain under native configuration control.

Without a catalog, or if its `agents/` directory is missing or empty, the
plugin supplies no agents. Legacy bundled-agent selections are not automatically
applied to the distinct catalog-agent selection; select catalog agents
deliberately after migrating. Existing native agents remain untouched and may
conflict with catalog IDs; review them before making any manual changes.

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
