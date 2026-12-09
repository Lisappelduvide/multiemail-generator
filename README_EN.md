# Multi-Template Email Generator

[English](README_En.md) | [简体中文](README.md)

A locally running email generation tool that abstracts frequently used fixed content in email subjects and bodies into parameters. Fill in the parameters once, and you can quickly generate emails with consistent formatting and varied content.

For individuals or teams who frequently send similar emails such as notifications, reconciliation, password, and status updates.

## Core Features

- Template-based generation: save the fixed structure and wording of an email as a template, and set the changing content as parameters.
- Parameter reuse: multiple email scenarios can share the same parameters, reducing repetitive input.
- Batch email generation: generate multiple emails for one business scenario, flexibly handling identical or different fields.
- Email preview: after generation, preview the subject, body, recipient list, and attachment reminders in the page.
- One-click copy: copy the generated content and paste it into your email client to complete the sending step.

## Use Cases

- A batch of emails has a largely fixed structure and wording, with only some fields differing.
- A business scenario may involve multiple emails, where some fields need to stay consistent and others need to be filled in separately.
- Manual copy-paste tends to miss fields, introduce errors, or confuse recipients.
- You want a unified preview and check before sending.

By managing templates and parameters, this tool standardizes repetitive email content, reduces human error from manual editing, and improves email processing efficiency.

## Core Concepts

- **Template**: the configuration of one email, including name, subject template, body template, recipients, attachment requirements, and parameter definitions.
- **Placeholder**: a replaceable position in a template, written as `{{variableName}}`, which is replaced by the parameter value when the email is generated.
- **Dynamic parameter**: a value that must be filled in each time an email is generated.
- **Fixed parameter**: a value that does not appear in the input form and directly uses the template's default value, such as semantic fields like company name, country, project name, partner, and salutation. To change it, adjust the default value in the template editor.
- **Group**: a tag used to organize the template list, for example by business line, customer, or project.
- **Template bundle**: multiple emails in the same business scenario bound to the same `bundleId` so that they share common parameters.
- **Common parameter**: a dynamic parameter that every email in a bundle has and whose default value is exactly the same. Fill it in once to use it for all emails in the bundle.
- **Specific parameter**: a parameter that appears only in some emails, or whose default value differs between emails; it is filled in per email.
- **Infer from examples**: paste a subject or body containing real example values, and the tool automatically rewrites it into a template with placeholders and adds the parameter definitions.

## Quick Start

### 1. Start the service

The page uses ES Modules and the data is served by a local JSON API. Browsers do not allow loading modules or accessing local files over the `file://` protocol.

On Windows:

1. Double-click `start.bat` in the project root.
2. The script checks the Python environment and port 8765, then silently starts the service in the background with `pythonw.exe` and opens <http://127.0.0.1:8765/index.html>.
3. To stop it, double-click `stop.bat`.

Manual start (shows a console window):

```bat
py -3 server/server.py 8765
```

If port 8765 is already in use, change the `PORT` variable in `start.bat` and `stop.bat`.

### 2. Create a template

1. Click "New Template" in the top-right corner of the page.
2. Fill in the template name, group, subject template, and body template.
3. Use `{{variableName}}` in the subject and body to mark the content to be replaced.
4. Configure To / CC / BCC addresses, attachment requirements, and parameters.
5. Click Save.

### 3. Fill in parameters and generate emails

1. Select a template in the template list.
2. Fill in this email's values in the "Fill in dynamic parameters" area.
3. Check the live preview to confirm the subject, body, recipients, and attachment reminders.
4. Click the corresponding copy button to copy the content into your email client.

The tool does not send emails automatically.

## Main Workflows

### Detect existing placeholders

If you have already written `{{var}}` in the subject or body, click "Detect Placeholders" to automatically complete the parameter definitions. Existing parameters are not overwritten.

If a placeholder identifier belongs to a preset fixed field — such as `company`, `country`, `project`, `partner`, `salutation`, `sftpAddress`, `sftpFolder` — the parameter is automatically set as fixed and does not appear in the input form.

### Infer placeholders from examples

If the subject or body contains concrete example values instead of `{{var}}`, use "Infer Placeholders from Examples". It calls the local service, rewrites the example text into a placeholder template, and adds the parameter definitions and default values.

Common detection rules:

- Existing `{{var}}` are kept as-is.
- A number with thousands separators, or at least 4 digits followed by `pcs` / `pieces` → `{{quantity}}pcs`, with the unit kept outside the placeholder.
- A descriptive fragment between a quantity and a batch → `{{product}}`, marked as inferred and requiring manual confirmation.
- Six or more consecutive asterisks → `{{password}}`, enabled only in the "infer from examples" path.

The inference feature processes text only in memory and neither reads nor writes files. Afterward, be sure to check the preview and the parameter default values.

### Import templates

"Import DOCX Template" on the template management page supports uploading `.docx` Word documents. The flow is: upload → in-memory parsing on the server → preview and modify all fields → save as a system template.

- Parsing is performed by the local service via `POST /api/import-docx`; the file is processed only in memory and is not written to disk.
- Only the `.docx` extension and ZIP format are accepted, with a 20 MB file size limit.
- Sender, To, CC, BCC, subject, body, and other content are identified through field aliases.
- Continuation email addresses within the same field keep that field's role; other contact addresses are listed as "unclassified emails" for confirmation.
- Red text fragments are treated as variable clues; a "Variable Description" section in the document brings in parameter descriptions.
- All parsed fields can be modified on the preview page. Templates with duplicate names are automatically renamed, and existing templates are not overwritten.
- Known limitation: the template structure only stores To / CC / BCC; the sender and parameter descriptions in the document appear only in the preview and are not written into the template. Unusual field labels or layouts may not be fully recognized and require manual confirmation.

### Template bundles and common parameters

Multiple emails in the same business scenario can be bound to the same `bundleId`, forming a template bundle. For example: an output notification email and its corresponding password email.

Common parameters are determined automatically: a dynamic parameter that every email in the bundle has and whose default value is exactly the same is listed as a common parameter; the remaining parameters are filled in per email.

A common parameter is filled in once and applies to all emails in the bundle; switching emails does not lose it. The bundle's common values are stored in `settings.json` under `sharedValues`, separately from the template definitions.

The top-right of the preview area offers a "Current Email / Whole Bundle" switch. The bundle view shows all emails at once, with options to copy an individual email or the whole bundle.

## Email Addresses and Attachments

- To / CC / BCC are configured independently for each email, even within the same template bundle.
- Addresses can be added and removed one by one, or pasted in bulk and automatically split on commas, semicolons, Chinese enumeration commas (、), newlines, or whitespace.
- Invalid email addresses are highlighted in red and block saving.
- Email addresses do not appear as dynamic parameters in the input form and are not considered when determining common parameters.
- Attachment requirements are configured independently per email. You can enter a description, a default path, whether it is required, and whether multiple attachments are allowed.
- The default path is only a reminder and does not mean that a file has been uploaded or attached.
- This tool does not implement SMTP sending or attachment uploading.

## Data Storage

Runtime data is stored in three JSON files in the project's `data/` directory, encoded in UTF-8, with no database dependency.

| File | Contents |
| --- | --- |
| `templates.json` | Template subjects, bodies, email addresses, attachment requirements, and parameter definitions |
| `groups.json` | Groups and template bundle definitions |
| `settings.json` | Current selection, group filter, entered values, and common values of template bundles |

The project ships with `data/default-templates.json` as a seed of sample data for first-time initialization. When runtime data already exists, changing it does not overwrite `templates.json`.

Changes to templates, groups, email addresses, or parameter values are saved automatically. The top of the page shows "Saving / Saved / Save failed". The server writes JSON using a temporary file plus atomic replacement to reduce the risk of corruption caused by concurrent writes.

If a JSON file is corrupted, the page shows the specific file and reason, and offers a "Rebuild this file with initial data" button. The project does not automatically back up data or keep history; for important data, copy the `data/` directory yourself.

## Local Folder Links

Each template can be configured with a `sourcePath` to associate a local working directory, for example `C:\work\orders\customer-a`.

"Open Folder" in the list requests the local service's `/open-folder?path=...` endpoint, which calls the system file manager to open the directory. This endpoint accepts only same-origin local requests and existing absolute paths. If the service does not support the endpoint, the page falls back to copying the path.

## Security Notes

- The page binds only to local `127.0.0.1`; it is not exposed to external networks and requires no administrator privileges.
- All `/api/*` requests must carry the `X-Local-App: 1` header; when an `Origin` header is present, it must be same-origin local, otherwise a 403 is returned.
- The server only allows reading and writing three whitelisted JSON files and does not accept arbitrary paths.
- Write requests must use `application/json` and are subject to a size limit; submitted data is structurally validated and filtered against a field whitelist.
- `data/`, `server/`, `server.log`, and the start/stop scripts are not exposed over HTTP; data can only be read through `/api/*`.
- Runtime logs record only event and error types, not email bodies or email addresses.
- Preview content is written with `textContent` / `value` and is never executed as HTML.
- Deleting a template or replacing all imported content requires a second confirmation.

## Project Structure

```text
multiemail-generator/
├─ index.html                       Page entry point
├─ start.bat / stop.bat             Windows start/stop scripts
├─ server/
│  ├─ server.py                     Local HTTP service and JSON API
│  ├─ docx_import.py                DOCX parsing and placeholder inference rules
│  └─ stop_server.ps1               Stop script
├─ data/                            Runtime JSON data (not version controlled)
├─ assets/
│  ├─ css/                          Styles
│  ├─ components/                   Common UI components
│  └─ js/                           App state, template engine, and business modules
├─ tests/                           Automated tests and sample generation scripts
├─ README.md                        Project documentation (Chinese)
├─ README_EN.md                     Project documentation (English)
└─ CHANGELOG.md                     Version history
```

The backend uses only the Python 3 standard library; the frontend is plain HTML / CSS / JavaScript with no framework and no build step.

After changing Python code under `server/`, restart the service; changes to static page files usually take effect after a browser refresh.

## Running Tests

```bat
py -3 -m unittest discover -s tests -v
```

The tests cover name and field detection in sample DOCX files, email role classification, subject and body placeholders, parameter states, exceptional inputs, HTTP endpoint authentication, and both the plain-text and HTTP paths of the editor's "infer placeholders from examples" feature. Cases that depend on optional external sample files are skipped automatically when those files are not present on the machine.

## Known Limitations

- Generates local content only; does not send emails, upload attachments, or provide cloud sync.
- Placeholder detection and DOCX parsing are heuristic; complex layouts require manual verification.
- The template data structure does not store the sender; the sender in a document appears only in the import preview.
- Parameter "descriptions" appear only in the import preview and are not written into the template definition.
- No automatic backup, version history, or multi-user collaboration.
- The start/stop scripts target Windows; on other platforms run `py -3 server/server.py 8765` manually.
