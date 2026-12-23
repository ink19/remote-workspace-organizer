# Publishing Guide (VS Code Marketplace & Open VSX)

This project is ready to publish to **both** the official **Visual Studio Marketplace** (for VS Code) and **Open VSX Registry** (used by Cursor, Windsurf, VSCodium, etc.).

## 1. Update `package.json` Identifiers

Before publishing, open `package.json` and replace the two placeholders:

1. `"publisher": "your-publisher-id"` -> your actual publisher ID (e.g. `"gerongwu"`).
2. `"repository"`, `"bugs"`, `"homepage"` -> your actual GitHub repository URL (or remove those three fields if you don't plan to host the repo publicly yet).

> Tip: Use the **exact same Publisher ID** on both Visual Studio Marketplace and Open VSX if available.

---

## 2. Publish to VS Code Marketplace (`marketplace.visualstudio.com`)

### Step A: Create a Publisher & PAT (one-time)
1. Go to https://dev.azure.com and sign in with your Microsoft account.
2. Click **User Settings** (top-right gear/person icon) -> **Personal access tokens** -> **+ New Token**:
   - **Organization**: **All accessible organizations** (important!)
   - **Scopes**: Click *Show all scopes* -> check **Marketplace -> Manage**
   - Click **Create** and copy the token (save it securely).
3. Go to https://marketplace.visualstudio.com/manage -> **Create publisher**:
   - Set your **ID** (e.g. `gerongwu`) and **Name**.

### Step B: Login & Publish from Terminal
```bash
cd /Users/gerongwu/Documents/remote-workspace-organizer

# 1. Login once with your Publisher ID and Azure DevOps PAT
npx vsce login <YOUR_PUBLISHER_ID>

# 2. Build, test, and publish
npm run build && npm test && npm run publish:vscode
```

Your extension will be live within ~2 minutes at:
`https://marketplace.visualstudio.com/items?itemName=<YOUR_PUBLISHER_ID>.remote-workspace-organizer`

---

## 3. Publish to Open VSX (`open-vsx.org` — for Cursor & VSCodium)

Cursor's built-in Extensions panel searches **Open VSX**, so publishing here lets Cursor users install directly from the Extensions tab!

### Step A: Create a Namespace & Access Token (one-time)
1. Sign in at https://open-vsx.org using your GitHub account.
2. Complete the Eclipse Open VSX Publisher Agreement (prompted in your Profile -> Settings).
3. Go to **Profile -> Access Tokens** -> **Generate New Token** and copy it.
4. Create your namespace (matches your `publisher` ID):
   ```bash
   npx ovsx create-namespace <YOUR_PUBLISHER_ID> -p <YOUR_OVSX_TOKEN>
   ```

### Step B: Publish the `.vsix`
```bash
cd /Users/gerongwu/Documents/remote-workspace-organizer

# Package the .vsix (if not already built)
npm run package

# Publish to Open VSX
npx ovsx publish remote-workspace-organizer-0.2.1.vsix -p <YOUR_OVSX_TOKEN>
```

---

## 4. Releasing Future Versions

```bash
# Bump version (patch / minor / major) and publish to VS Code Marketplace
npx vsce publish patch --no-dependencies

# Also publish the newly built version to Open VSX
npm run package && npx ovsx publish -p <YOUR_OVSX_TOKEN>
```
