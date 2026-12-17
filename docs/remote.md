# Browse from another Mac

Build Shelves and index your folder on the Mac that stores your books. Keep that Mac awake and the library drive mounted when you want the originals. Choose one of the following ways to connect.

## Read-only SSH session

On a second Mac with SSH access, copy [Shelves.command](../scripts/Shelves.command) and double-click it. Enter your SSH destination when prompted. The launcher expects the project in `~/shelves` on the remote Mac and looks for Node on the remote PATH, including standard Homebrew directories.

For another location, launch the script from Terminal with your own values. The remote directory can be absolute or relative to the remote home directory. Use the remote result of `command -v node` for an absolute executable path if needed.

```sh
SHELVES_HOST=reader@library-mac \
SHELVES_REMOTE_DIR="Projects/My Library/shelves" \
SHELVES_REMOTE_NODE=/opt/homebrew/bin/node \
./scripts/Shelves.command
```

Keep the Terminal window open. The launcher starts a dedicated read-only server and forwards a random local port. Close the session with Control-C. To check connectivity from a script, set `SHELVES_HOST` and pass `--check` to print the catalog count.

You can browse, search, open editions, copy a passage reference, walk the room and download originals. Changes to tables and edition groups require an editable session.

## Optional direct link over Tailscale

For a permanent address, use a dedicated [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) HTTPS port. Check `tailscale serve status` for conflicts first. Replace the example DNS name and owner login with the actual values. Keep the first command running on the library Mac and run the second in another terminal.

```sh
SHELVES_TAILNET_HOST=library.example.ts.net:7384 SHELVES_TAILNET_LOGIN=owner@example.test PORT=17384 npm start -- --tailnet
tailscale serve --bg --https=7384 http://127.0.0.1:17384
```

Visit `https://library.example.ts.net:7384/` from a device signed into that account. The server requires the configured host and Serve login on every request, including downloads. It rejects missing identities, including tagged clients. This trusts Serve to set the identity header and trusts local processes on the library Mac. Keep the backend on loopback and use only Serve as the proxy. Never publish the personal library with Funnel.

The link is read-only by default. Add `--allow-edits` after `--tailnet` only if devices on this account should also change tables and groups. To remove this specific mapping, run `tailscale serve --https=7384 off` and stop the dedicated server.

## Remote agents

For remote agents use the same [MCP stdio transport](https://modelcontextprotocol.io/specification/latest/basic/transports) over SSH. Set the client command to `ssh` and use the following arguments. This requires noninteractive SSH access to the library Mac. The independent MCP connection retains its normal editing permissions.

```json
["-T", "-o", "BatchMode=yes", "reader@library-mac", "/opt/homebrew/bin/node", "shelves/server/mcp.ts"]
```

Replace the host, executable and project path with your own. The [MCP guide](agents.md) describes the permissions and available tools.
