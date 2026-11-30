# betools

## Client data: never real

This repository is public. **Do not use real client information** when developing, writing tests or fixtures,
or taking screenshots. That includes:

- names of clients and of their projects, products or folders (`~/workdir/clients/<client>`);
- real Jira ticket keys and numbers;
- AWS accounts, endpoints, ARNs, hostnames and resource names;
- people's names, emails and personal paths;
- text copied from real sessions or transcripts.

Always use fictional data: clients like Acme, Globex, Initech, Umbrella or Hooli; tickets like `OPS-123`,
`ACME-7` or `DATA-14`; paths like `/home/user/workdir/clients/acme`.

Screenshots (README, `docs/screenshots/`, e2e tests) are generated with the isolated test instance and fictional
data, never with the user's real app or real sessions.

Before committing, review the diff for client names or real tickets. If something slipped into a commit that was
already pushed, another commit fixing it is not enough: it has to be removed from the history.

## Releases

- Versions follow [Semantic Versioning](https://semver.org/) and [CHANGELOG.md](CHANGELOG.md) follows
  [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/): one `## [X.Y.Z] - YYYY-MM-DD` section per
  version, with `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed` and `Security` groups, and a compare link
  at the bottom. Technical notes go in PLAN.md under "Implementation notes by version".
- Each release: bump `package.json`, add the CHANGELOG section, commit `betools X.Y.Z: <summary>`, annotated tag
  `vX.Y.Z` on that commit, push, `npm run dist`, check that the `.deb` has no client data, and create the GitHub
  release titled `vX.Y.Z`, with the CHANGELOG section as notes and the `.deb` attached.

## Language

Everything in the repository is in English: README, PLAN.md, this file, release titles and notes, and the UI.
