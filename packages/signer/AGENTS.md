# @binference/signer

The owner and agent keys, and the signer process that holds the agent key and checks the hard
rules.

The root [AGENTS.md](../../AGENTS.md) applies here. Rules for this package:

- It is money code: the 95% coverage bar and Stryker's 80% mutation score. A change here runs the
  `review-money-path` skill.
- It imports only `core` and `chain`. It reads no file, config, database or network: it decides
  the keys, and the composition root hands it the `SecretStore` the unlock mode names. Platform
  stores the bytes.
- The signer process runs under Node's permission model with no grant and drops every scope once
  it is loaded, so its code never opens a file, a socket, a process or a worker, and never loads a
  module after start: no dynamic `import()` on its path. `src/process/signer-sandbox.test.ts`
  builds the entry and proves it; keep it passing.
- The signer's channel is its standard input and output: the settings line, the agent key's line,
  then one JSON request per line, answered in order, one at a time. The `authorize` request is
  `AuthorizeInput` of `@binference/chain`, shared with the engine and custody; the envelope,
  answers and faults have their schemas in `src/requests/`. An unknown request is refused, never
  guessed at. `openSignerClient` is the chain `SignerProcess` port and passes its suite, in
  process and against the built signer. The `authorizeSignIn` request (`SignInAuthorizeInput`) is
  rule 4's one exception (decision 0477): `src/rules/sign-in-rule.ts` signs a launch wallet's
  `personal_sign` only when the message fits the template the settings hold for its launchpad on
  the wallet's chain, byte for byte, and `sign-in-rule.property.test.ts` holds it to an oracle
  written apart. A refused sign-in is logged and raises no notice of a trade.
- The hard rules (keys spec, section 5.2) live in `src/rules/`, one file per rule. A change to a
  rule moves its test that breaks only that rule and the oracle of
  `check-hard-rules.property.test.ts` in the same commit; the oracle is written apart from the
  rules and must stay that way. Stryker's 80% bar applies to them.
- Rules 2 and 3 read a call's inputs where `allowed.callInputs` names its function (decision
  0302): `src/rules/abi-heads.schema.ts` reads each top-level head from the calldata as the ABI
  encodes it, and a check whose function or heads it cannot read refuses the call as rule 2.
- Rule 5 refuses a fee per gas above the chain's cap in the settings' `networkFeeCaps`, whatever
  the authorization, and everything on a chain with no cap there (decision 0143). It refuses
  everything after an authorization expired but a cancel of the confirmed intent, for 60 seconds
  after its confirmation expired (decision 0116).
- Privy's authorization payload is `authorizationPayload` of `@binference/chain`. Its known
  answers from Privy's own SDK live here, and `src/privy-sdk/` holds it to the SDK's bytes for any
  request, with `@privy-io/node` as a test-only dependency. A change to the payload's bytes breaks
  every signature Privy checks.
- Keys never reach a log, an error, a test title or an assertion message. A private half travels
  as a Node `KeyObject` or a `Secret`; tests compare public halves. Buffers that held a private
  scalar or its DER are zeroed once used.
- Randomness for keys comes from Node's crypto, which draws on the OS CSPRNG. Checksums and other
  values derived from a key are compared with `timingSafeEqual`.
- Key formats are pinned by known-answer tests built outside this code (RFC 4648 and SEC 2
  vectors, Python's hashlib and base64, the openssl command line). A change that breaks one breaks
  every owner's saved code or agent-key file: it needs a new version, never an edit.
- The agent key's entry is `agent-key` in every unlock mode; the `manual` mode's file is the
  passphrase store's sealed secret (keys spec, section 3), never a second format.
