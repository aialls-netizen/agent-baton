# Security Policy

## Reporting a Vulnerability

Please report security issues — including secret-redaction bypasses, command injection via git/clipboard arguments, path traversal when reading or writing `.baton/` capsules, or XSS in HTML timeline exports — privately via GitHub **Security Advisories** under the Security tab of this repository.

## Security Guarantees

- **100% Local & Offline**: `agent-baton` makes zero outbound network calls and never uploads transcripts or diffs to any third-party service.
- **Automatic Secret Scrubbing**: Credentials, API keys, private keys, database URLs with passwords, and local workstation home paths are scrubbed before capsules are written or copied.
- **No Shell Interpolation**: External commands (`git`, clipboard helpers) are invoked strictly with argument arrays (`shell: false`).
- **Zero Runtime Dependencies**: Eliminates third-party npm runtime supply-chain risk.
- **Safe Read-Only Resume**: `agent-baton resume` and `agent-baton check` never execute verification commands from capsules automatically.
