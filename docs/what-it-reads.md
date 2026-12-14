# What lexcode reads

The short version is in the [README](../README.md#what-it-reads). This page
lists every file, directory and extension a scan reads or leaves out. How each
language and manifest is read, rule by rule, is in
[rules/README.md](../rules/README.md).

## Which files

| Where the scan runs | What it reads |
|---|---|
| Inside a git work tree | Files tracked by git or trackable by it, honoring `.gitignore` |
| Outside a git work tree | Every file under the directory, less the root `.gitignore`'s simple patterns (a name, `dir/`, a glob such as `*.ext`, and a leading `/`) and the directories in the next table. Negations (`!pattern`) are not supported, and neither is a `.gitignore` below the root; the scan says so in a notice |

`app.scope` in `lexlint.yml` narrows the read, as the lint reads it.

### Left out outside a git work tree

| Kind | Directories |
|---|---|
| Python environments and caches | `.venv`, `venv` and `env` where a `pyvenv.cfg` says they are one; `site-packages`, `__pycache__`, `.tox`, `.nox`, `.mypy_cache`, `.pytest_cache` |
| Web framework output | `.next`, `.nuxt`, `.svelte-kit` |
| Build output | `target`, `.gradle`, `.terraform`, `.build`, `DerivedData` |
| .NET build output | `obj` where it holds a `project.assets.json`; `bin` where it holds a `Debug` or `Release` directory |

### Never read

| Kind | What |
|---|---|
| Dependencies and build output | `node_modules`, `vendor`, `dist`, `build`, `.git`, `Pods`, `Carthage`, and a legacy NuGet restore folder (a `packages` directory whose subdirectories hold a `.nupkg`; a `packages/` of your own code is read) |
| Minified or bundled files | Including any named `*.min.js`, `*.bundle.js`, `vendor.*.js` or `*.vendor.js` |
| C# the compiler generated | `*.g.cs` and `*.g.i.cs` (a `*.Designer.cs` is read) |
| Generated Swift | `*.generated.swift`, `*+Generated.swift`, `*.pb.swift`, `*.grpc.swift`, and any `.swift` file under a directory named `GeneratedSources`, where swift-openapi-generator writes its output (the name is case-sensitive, and other files there are read) |
| Other generated code | A file with a line over 100,000 characters (counted in a notice) |
| Links and large files | Symbolic links, and files over 5 MB |
| Files you cannot open | Counted in a notice |

A file the engine could not read in full is named in a notice, with the
reason: it did not parse in full, a rule ran past the engine's 30-second
limit on it, or it was past the engine's size, memory or match limits. The
time limit is wall-clock time, so on a loaded machine two scans of the same
code can name different files.

### Tests, unless you pass `--include-tests`

| Kind | Left out |
|---|---|
| Test directories | `test`, `tests`, `__tests__`, `spec`, `fixtures`, `testdata`, `benches`, `androidTest`, `testFixtures`, `integrationTest` |
| Kotlin Multiplatform test source sets | `commonTest`, `jvmTest`, `androidUnitTest`, `androidInstrumentedTest`, `iosTest`, `jsTest`, `nativeTest` |
| .NET test projects | A directory whose name ends in `.Tests`, `.Test`, `.UnitTests`, `.IntegrationTests`, `.FunctionalTests`, `.AcceptanceTests` or `.Specs`, so `src/MyApp.Tests` |
| Xcode test targets | A directory whose name ends in `Tests` with a capital T, so `WikipediaTests`, `WikipediaUITests`, `UITests`, `APITests` and `iOSTests` but not `Contests` |
| Rust test modules | Code inside a `#[cfg(test)]` module |

The directory names match in any case (so Symfony's `Tests` and Magento's
`Test` are left out too), except the Xcode test targets, which are
case-sensitive.

## Languages

| Language | Files |
|---|---|
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` |
| Python | `.py`, `.pyi` |
| Go | `.go` |
| Ruby | `.rb`, `.rake`, `.ru` and `.gemspec` files, and a `Rakefile`, `Fastfile`, `Appfile` or `Capfile` |
| Java | `.java` |
| Kotlin | `.kt`, `.kts` |
| PHP | `.php`, `.phtml`, and `.inc`, `.module`, `.theme` and `.install` files that open with `<?php` |
| C# | `.cs` (`.csx` and `.cake` scripts are not read) |
| Swift | `.swift` |
| Rust | `.rs` |

Code in any other language (Objective-C, F#, Visual Basic and the like) is not
read. The scan names each such language with its file count in a notice, so a
missing activity there reads as "not checked", never as "not there".

### Views and templates

| View | Files | What is read |
|---|---|---|
| Vue, Svelte, HTML | `.vue`, `.svelte`, `.html`, `.htm` | The `<script>` blocks, as JavaScript |
| Jinja and Nunjucks | `.jinja`, `.jinja2`, `.j2`, `.njk` | Only the `<script>` blocks, as JavaScript |
| ERB | `.erb`, so `.html.erb` | Only the `<script>` blocks, as JavaScript |
| JSP | `.jsp`, `.jspf`, `.tag` | Only the `<script>` blocks, as JavaScript |
| Twig | `.twig`, so `.html.twig` | Only the `<script>` blocks, as JavaScript |
| Tera | `.tera`, so `.html.tera` | Only the `<script>` blocks, as JavaScript |
| Razor | `.cshtml`, `.razor` | The `<script>` blocks as JavaScript, and the `@code` and `@functions` blocks as C# |
| PHP and Blade | `.php`, `.phtml`, `.blade.php` | The whole file as PHP, and its `<script>` blocks as JavaScript as well |

In a Jinja, Nunjucks, ERB, JSP, Twig, Tera or Razor view, the Ruby, Java, C#
or template code inside the tags is not read. The tags are blanked, so line
numbers hold.

### Apple app configuration

For Apple apps lexcode also reads, as text, the files that declare what an app
may do: `Info.plist` (and Xcode's `<Target>-Info.plist`),
`PrivacyInfo.xcprivacy`, `*.entitlements` and `project.pbxproj`. A binary
plist is not read.

### Android manifest

For Android apps lexcode reads `AndroidManifest.xml`: a launcher activity, and
the permissions the app requests (the microphone, the advertising ID, the
biometric prompt, location, contacts, body sensors and health data). A
permission the manifest removes with the `tools:` prefix
(`tools:node="remove"` or `"removeAll"`) is not counted, and the manifest the
build merges in from libraries is not read.

### Windows package manifest

For packaged Windows apps lexcode reads, as text, `Package.appxmanifest`: the
microphone and location device capabilities and the contacts capability the app
declares. A capability inside an XML comment or a CDATA section is not counted.

### LTI tool configuration

For tools that install into Canvas, lexcode reads the `"privacy_level"` of a
Canvas extension in any `.json` file: `public`, `name_only` or `email_only`
sends the person's name or email to the tool, and `anonymous` does not.

### App Store privacy answers kept by fastlane

For iOS apps that keep their App Privacy answers with fastlane, lexcode reads
`app_privacy_details.json`: each data type marked linked to the person, and
each marked used for tracking. A type marked not linked, and "data not
collected", are not counted.

### Alexa skill manifest

For Alexa skills lexcode reads `skill.json`: whether the skill declares that
it uses personal information (`usesPersonalInfo`), and the permissions it
requests for the customer's name, email address, phone number, device address
or location.

### Browser extension manifest

For browser extensions lexcode reads the `manifest.json` that holds
`"manifest_version"`: the `history` and `cookies` permissions, and access to
every site (`<all_urls>`, or a `*` host with any path) under
`"host_permissions"` or `"permissions"`, under any manifest version. A web app
manifest, also named `manifest.json`, is not read.

### Slack app manifest

For Slack apps lexcode reads the scopes a JSON `manifest.json` requests under
`"oauth_config"`, for the bot or the user: `users:read.email` and
`users.profile:read` (the email addresses and profiles of people in a
workspace), and the `history` scopes of channels, private channels, direct
messages and group direct messages.

### Shopify app configuration

For Shopify apps lexcode reads, as text, `shopify.app.toml` and each named
`shopify.app.<name>.toml`: the customer and order access scopes
(`read_customers`, `write_customers`, `read_orders`, `write_orders`) the
`scopes` string of the `[access_scopes]` table requests. A scope in
`optional_scopes`, or on a line commented out with `#`, is not counted.

### Google Apps Script manifest

For Apps Script projects lexcode reads `appsscript.json`: the contacts scopes
and the Gmail scopes that read mail, among the `"oauthScopes"` the project
asks for. Drive alone, the Gmail send scope, and the Gmail scopes that manage
drafts or edit labels, are not counted.

### SMART App Launch configuration

For FHIR servers lexcode reads, as text, `.well-known/smart-configuration`:
the patient-level scopes (`patient/` and a resource type or `*`, with v1 or v2
permissions) listed in its `"scopes_supported"` array. `user/` and `system/`
scopes, and `openid`, `launch` and the other identity and launch scopes, are
not counted.

### SPDX document

For SPDX 3.0 documents in JSON-LD lexcode reads files named `*.spdx.json`
(SPDX 2.3's suggested name for JSON, applied to 3.0): an AI package's
`ai_useSensitivePersonalInformation` or a dataset's
`dataset_hasSensitivePersonalInformation` set to `"yes"`. `no` and
`noAssertion` are not counted, and the tag-value and YAML forms are not read.

### CycloneDX bill of materials

For CycloneDX bills of materials lexcode reads `bom.json` and `*.cdx.json`: a
`machine-learning-model` component whose model card lists datasets in
`modelCard.modelParameters.datasets`. A model component without datasets is
not counted, and the XML form is not read.

### Declaration files

Some files exist to say what software does: an Android manifest, an Apple
privacy manifest, a browser extension's `manifest.json`, a privacy policy kept
in the repository, a model card. LexLint keeps a list of them, and lexcode
carries a copy, `rules/declaration-files.snapshot.yml`. Every file in scope
whose path matches one of the list's patterns is listed in the record's
`declaration_files` section, with the rules the file can be handed to, or the
note that lexcode does not read it. In a pattern, `**/` stands for any number
of directories, the root included; directory names match exactly and the file
name in any case.

| Kind | Paths matched | Must hold in its first 64 KB |
|---|---|---|
| Apple privacy manifest | `**/PrivacyInfo.xcprivacy` |  |
| iOS and macOS Info.plist | `**/Info.plist`, `**/*-Info.plist` |  |
| Apple entitlements file | `**/*.entitlements` |  |
| Android manifest | `**/AndroidManifest.xml` |  |
| Expo app config (app.json) | `**/app.json` | `"expo"` |
| App Store privacy answers kept by fastlane | `**/fastlane/app_privacy_details.json` |  |
| Windows package manifest | `**/Package.appxmanifest` |  |
| Browser extension manifest | `**/manifest.json` | `manifest_version` |
| Alexa skill manifest | `**/skill-package/skill.json`, `**/skill.json` | `privacyAndCompliance` |
| Slack app manifest | `**/manifest.json` | `oauth_config` |
| Shopify app configuration | `**/shopify.app.toml`, `**/shopify.app.*.toml` |  |
| Google Apps Script manifest | `**/appsscript.json` |  |
| App association files | `**/.well-known/assetlinks.json`, `**/.well-known/apple-app-site-association` |  |
| Privacy policy or terms kept in the repository | `**/PRIVACY.md`, `**/PRIVACY_POLICY.md`, `**/privacy-policy.md`, `**/privacy-policy.mdx`, `**/privacy-policy.html`, `**/TERMS.md`, `**/terms-of-service.md` |  |
| Data protection records and privacy-regime notes | `**/ROPA*.md`, `**/DPIA*.md`, `**/PIA.md`, `**/data-inventory.md`, `**/data-map.md`, `**/HIPAA.md`, `**/GDPR.md`, `**/CCPA.md`, `**/COMPLIANCE.md` |  |
| Accessibility conformance report or statement | `**/VPAT*.md`, `**/ACCESSIBILITY.md`, `**/accessibility-statement*` |  |
| Model card | `**/MODEL_CARD.md`, `**/modelcard.md` |  |
| Dataset card or datasheet | `**/DATASHEET.md`, `**/dataset_card.md` |  |
| System prompt | `**/system_prompt*`, `**/system-prompt*`, `**/*.system.md`, `**/prompts/system*`, `**/prompts/**/system*` |  |
| A2A agent card | `**/.well-known/agent-card.json`, `**/agent-card.json` |  |
| AI Catalog document | `**/.well-known/ai-catalog.json`, `**/ai-catalog.json` |  |
| Agent Skill | `**/SKILL.md` |  |
| CycloneDX bill of materials | `**/bom.json`, `**/bom.xml`, `**/*.cdx.json`, `**/*.cdx.xml` |  |
| SPDX document | `**/*.spdx.json`, `**/*.spdx`, `**/*.spdx.yaml`, `**/*.spdx.yml` |  |
| LTI tool configuration (Canvas JSON) | `**/*.json` | `"privacy_level"` |
| SMART App Launch configuration | `**/.well-known/smart-configuration` |  |
| OpenAPI description | `**/openapi.json`, `**/openapi.yaml`, `**/swagger.json` |  |
| ads.txt and app-ads.txt | `**/ads.txt`, `**/app-ads.txt` |  |
| publiccode.yml | `**/publiccode.yml` |  |

A kind with a literal in the last column is shared with files that declare
nothing (a web app's `manifest.json` holds no `manifest_version`), so for a path
one of those patterns matches, lexcode reads the file's first 64 KB (65,536
bytes) and lists it only when the literal is there. Because the LTI tool
configuration's pattern is `**/*.json`, that means every `.json` file in scope
has its first 64 KB read for the section. No other file is opened for it; the
rules read files as they always do.

`read_by` names the rules the file can be handed to: by language, by the
rule's `paths.include` and by a `paths.exclude` that names a directory. It is
an upper bound, not a record of a match: the include test folds case in the
pattern's last segment, and of the directories before it checks only that the
file's path holds each run of literal names, in the same case (`.github/workflows`
for `.github/workflows/*.yml`, so a workflow rule is not named for a YAML file
elsewhere). A rule can be named for a file the engine then skips, never left
out for one it reads.

The section follows the scope: a test directory's manifest is listed only with
`--include-tests`, and `app.scope` applies. It does not widen the read either:
`node_modules/`, `vendor/`, `Pods/` and `Carthage/` stay unread. A file under a
dependency directory lexcode does read, such as `third_party/<name>/` or a
tracked `.gradle/`, is listed with that dependency named, since a dependency's
declaration still speaks for the app.

## Package manifests

| Ecosystem | Files |
|---|---|
| npm | `package.json`, with `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock` |
| PyPI | `pyproject.toml`, `requirements*.txt`, `uv.lock`, `poetry.lock` |
| Go | `go.mod` |
| RubyGems | `Gemfile` or `gems.rb`, with `Gemfile.lock` or `gems.locked`, and `*.gemspec` |
| Maven and Gradle | `pom.xml`; Gradle's `build.gradle` and `build.gradle.kts` with their version catalogs (`gradle/*.versions.toml`), and the constants and `findLibrary` lookups in `buildSrc` and `build-logic` |
| Composer | `composer.json`, with the `composer.lock` beside it |
| NuGet | `*.csproj`, `*.fsproj`, `*.vbproj`, `Directory.Build.props`, `Directory.Build.targets`, `Directory.Packages.props` and `packages.config`, with the `packages.lock.json` beside a project |
| Cargo | `Cargo.toml`, with the `Cargo.lock` beside it or above it |
| Swift packages | `Package.swift`, and the Swift packages of an Xcode project's `project.pbxproj`, with `Package.resolved` |
| CocoaPods | `Podfile` and `Podfile.lock` |

Carthage's `Cartfile.resolved` is not read; the scan counts its entries in a
notice.
