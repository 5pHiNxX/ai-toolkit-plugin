# Authoring an AI Toolkit catalog

A catalog is **data**, not an npm package or plugin. It supplies inventory,
profiles, skillsets, skill files and optional agents to the separately installed
`ai-toolkit-plugin`. The plugin does not ship a catalog or download one by
default. Only publish or use content you have the right to distribute.

## A complete seven-file example

Create a new directory and place these files at the exact paths shown. All
content below is synthetic. The manifest, `.runtime` directory, `profiles`,
`skillsets` and `skills` are siblings at the catalog root.

```text
ai-toolkit.catalog.json
.runtime/skill-inventory.json
profiles/minimal.json
skillsets/taxonomy.json
skillsets/assignments.json
skillsets/definitions/basics.json
skills/hello/SKILL.md
```

**`ai-toolkit.catalog.json`**

```json
{
  "version": 1,
  "id": "example-catalog",
  "defaultProfile": "minimal"
}
```

**`.runtime/skill-inventory.json`**

```json
{
  "skills": [
    {
      "id": "hello",
      "name": "hello",
      "description": "A small greeting example.",
      "descriptionCharacters": 25,
      "sourceType": "custom",
      "path": "skills/hello/SKILL.md",
      "installed": true,
      "manualOnly": false,
      "metadata": {}
    }
  ],
  "diagnostics": []
}
```

**`profiles/minimal.json`**

```json
{
  "schemaVersion": 1,
  "name": "minimal",
  "description": "The example profile.",
  "skillsets": ["basics"]
}
```

**`skillsets/taxonomy.json`**

```json
{
  "version": 1,
  "categories": []
}
```

**`skillsets/assignments.json`**

```json
{
  "version": 1,
  "assignments": []
}
```

**`skillsets/definitions/basics.json`**

```json
{
  "name": "basics",
  "description": "The example skillset.",
  "extends": [],
  "skills": ["hello"]
}
```

**`skills/hello/SKILL.md`**

```markdown
---
name: hello
description: A small greeting example.
---

When asked for a greeting, respond politely and concisely.
```

## Format and resolution

### Catalog agents

Add an optional flat `agents/` directory with files named `<id>.md`, where the
ID is lowercase kebab-case. For example, `agents/reviewer.md`:

```markdown
---
description: Reviews changes for correctness.
mode: subagent
model: openai/example-model#high
permissions:
  - action: edit
    resource: "*"
    effect: deny
---

Review the changes and report actionable findings without editing files.
```

UTF-8 Markdown frontmatter must contain a nonempty `description`; its nonempty
body is the system prompt. Supported optional fields are `name` (must match the
filename), `mode` (`primary`, `subagent` or `all`, default `primary`), `model`
(`provider/model` optionally followed by `#variant`), `permissions` (ordered
OpenCode V2 `action`/`resource`/`effect` rules), `hidden`, `color`, positive
`steps`, and `request` with `headers` and/or `body`. Unsupported or malformed
fields, links, nested files, and invalid filenames are rejected rather than
silently ignored. Rules are appended to OpenCode's default agent permissions;
review the complete effective permission policy before enabling agents.

Agents begin unselected. `/toolkit` can activate them and select an active,
visible `primary` or `all` agent as the location's default. Clear the override
to return to the native OpenCode default. Saved selections are isolated per
location (including workspace ID) and catalog ID and can be exported into the
project selection file, which is shared by locations using that directory.
Previously selected missing or conflicting agents remain visible for deselection
without changing native agents.
Changing a default does not change agents already stored on sessions. The
plugin requires the process-wide `AI_TOOLKIT_REGISTER_AGENTS=1` opt-in and does
not replace native agent IDs. See its README for important permission and native
disabled-agent limitations. Catalog agents can contain arbitrary instructions,
model choices and permissions: review them and their provenance before use.

Use UTF-8 JSON with unique keys. The version 1 manifest accepts only
`version`, `id` and optional `defaultProfile`. IDs are case-sensitive:
catalog IDs are 1–128 characters, begin with an ASCII letter or digit, and
otherwise contain ASCII letters, digits, `.`, `_` or `-`. Keep an ID stable for
the same catalog; changing it creates a separate selection namespace. A remote
configuration's `id` must match the manifest exactly. `defaultProfile` must
name an existing profile or the built-in `all`; if omitted, a new selection is
empty. The reserved built-in `all` selects installed inventory skills.

The inventory has a `skills` array and a `diagnostics` array. Use `[]` for
diagnostics in an authored catalog; unresolved diagnostics are rejected.
Each skill needs a unique nonempty `id`, a nonempty `name`, a string
`description`, nonnegative integer `descriptionCharacters`, and `sourceType`
of `custom` or `external`. The example's count is the number of characters in
its description. Set `installed: true` and a portable root-relative `path`
ending in `SKILL.md` for a usable skill. A non-installed entry can set
`installed: false` and omit its path; selecting it fails until its content is
installed. Paths cannot escape the root, contain backslashes or traverse
symlinks. `manualOnly: true` disables automatic invocation; the default example
uses `false`. Optional `source` identifies provenance and enables source
selectors; use a portable repository identifier such as `owner/repository` or
an appropriate portable URL. `metadata` may carry upstream metadata; risk
values such as `high`, `critical` and `dangerous` are surfaced as warnings.
Metadata and provenance are claims, not security verification.

`taxonomy.json` and `assignments.json` use the version 1 shapes shown above.
Empty arrays are valid. A taxonomy category has a unique lowercase kebab-case
`id`, nonempty `name`, `description` and `dimension`, nonnegative integer
`targetSize`, and `activationPolicy` of `default-candidate`, `opt-in`,
`restricted` or `holding`. An assignment has an inventory `id`, a nonempty,
unique `categories` list, `confidence` of `high`, `medium` or `low`, and
`reviewRequired` plus `reviewReason`: use a nonempty reason of at most 200
characters when true, otherwise `null`. The special `uncategorized` category
must be the only category and have low confidence. Restricted assignments
produce warnings; they are not an execution sandbox.

Each `skillsets/definitions/<id>.json` is a generated-style definition with
exactly `name`, `description`, `extends` and `skills`. The filename and `name`
must match a lowercase kebab-case ID; `extends` names other generated
definitions, and `skills` contains exact inventory IDs, not globs. Optional
`skillsets/custom/<id>.json` supports `name`, `description`, and arrays
`skills`, `include`, `exclude`, `sources`, `extends` and `skillsets`; omitted
arrays are empty. Custom IDs cannot collide with generated definitions or
taxonomy categories. Custom `extends` and `skillsets` reference skillsets.
Inheritance references must exist and cycles are rejected.

Each `profiles/<id>.json` has a matching lowercase kebab-case `name`,
`schemaVersion: 1`, nonempty `description`, and a `skillsets` array. Optional
arrays are `extends`, `include`, `exclude` and `sources`; omitted arrays are
empty. `extends` references profiles, not skillsets, and cycles or missing
references are rejected. The older `{ "id": "<id>", "description": "..." }`
profile form is also accepted without `name` or `schemaVersion`. `all` is
reserved and cannot be a profile filename.

For profiles and custom skillsets, `include` and `exclude` accept exact skill
IDs or glob selectors such as `hello*`; an unknown exact ID is an error, while
a glob may match nothing. `sources` selects by inventory `source` and accepts
portable repository identifiers or URLs, not local file paths. Skillset
`skills` always uses exact IDs. Arrays must not contain duplicates. Inherited
and selected inclusions are combined, then exclusions are applied. An
explicitly selected missing or non-installed skill is an error.

Keep the **entire resource directory** for each installed skill, not only
`SKILL.md`: instructions may refer to supporting files alongside it. The plugin
reads instructions and may make their paths available to OpenCode; review
both the instructions and supporting files before use. A matching checksum
proves bytes match a pin, not that those bytes are safe or trustworthy.

## Validate locally

After the plugin is available, use an absolute path to this directory in a
project's `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{
    "package": "ai-toolkit-plugin",
    "options": {
      "catalog": { "path": "/absolute/path/to/example-catalog" }
    }
  }]
}
```

Use the platform's absolute path syntax; JSON requires escaped backslashes on
Windows. Open that project in OpenCode, use `/reload` if needed, then open
`/toolkit`. Check that `minimal`, `basics` and `hello` appear, and toggle the
skill to check the selection. A catalog setup, preflight or saved-selection
error is shown as catalog status in `/toolkit`; the plugin remains available,
but skill changes and project export are refused until it is fixed. This is a
manual local validation procedure, not a claim that it has been run.

For a pre-existing Toolkit checkout with no catalog manifest, set
`"catalog": { "path": "/absolute/path/to/ai-toolkit", "legacy": true }`.
This explicitly uses ID `ai-toolkit` and default profile `minimal`. Legacy
local selections and project files without `catalogId` belong to that ID.
Other IDs use separate local selections; project files tagged with a different
ID are refused rather than silently mixed. Back up and deliberately review any
selection before migrating it to a new catalog ID.

## Build and publish a flat release ZIP

1. Validate locally and review the complete catalog and its distribution
   permissions. Place optional license and notice files at the root where
   appropriate; the archive permits `LICENSE`, `LICENSE.txt`, `LICENSE.md`,
   `NOTICE`, `NOTICE.txt` and `NOTICE.md`.
2. From **inside the catalog root**, create a ZIP whose entries start at that
   root, not under an enclosing directory. For the seven-file example with
   the `zip` command:

   ```sh
   zip -r ../example-catalog.zip ai-toolkit.catalog.json .runtime/skill-inventory.json profiles skillsets skills
   ```

   Explicitly naming `.runtime/skill-inventory.json` matters: hidden files are
   commonly omitted by archive tools. If used, include `external-skills/` and
   `agents/`, if present, and permitted root license/notice files explicitly too. Include complete skill
   directories, but do not include other `.runtime` data, repository metadata,
   npm packages, or unrelated files. Inspect the archive with
   `unzip -l ../example-catalog.zip`.
3. Compute the digest of the final ZIP, not the extracted directory:

   ```sh
   sha256sum ../example-catalog.zip
   ```

   On PowerShell use
   `(Get-FileHash -Algorithm SHA256 ../example-catalog.zip).Hash.ToLowerInvariant()`.
4. Upload that exact ZIP as a public GitHub **release asset**. The supported
   URL shape is
   `https://github.com/OWNER/REPOSITORY/releases/download/TAG/ASSET.zip`;
   GitHub source archives are not supported. Configure the manifest ID, URL
   and lowercase 64-digit SHA-256:

   ```jsonc
   {
     "plugins": [{
       "package": "ai-toolkit-plugin",
       "options": {
         "catalog": {
           "id": "example-catalog",
           "url": "https://github.com/OWNER/REPOSITORY/releases/download/TAG/example-catalog.zip",
           "sha256": "<lowercase-64-digit-sha256>"
         }
       }
     }]
   }
   ```

Recompute and update the pin for each changed ZIP. Release downloads are
bounded to 32 MiB compressed, 128 MiB expanded, 16 MiB per file and 10,000
entries. Only stored or deflated regular files and directories are supported;
links, encryption, unsafe paths, case/Unicode aliases and unexpected root
contents are rejected. No incidental `.runtime` files are permitted.

The server stores verified releases in its user cache, scoped by OpenCode
location, catalog ID, and release source (GitHub owner/repository and asset
name; tags may change). An exact pinned cached archive is revalidated before
use. If a newly pinned release cannot be fetched or validated, the plugin may
use a previously verified cached release from that same scope and displays a
warning in `/toolkit`. That fallback has its **own previous digest**, not the
new requested pin; it is not proof that the new release was loaded. Check the
warning and restore access to the intended release when exact version
enforcement matters. An untrusted catalog should not be made trusted merely by
placing it in a cache.
