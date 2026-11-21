# Release status and deployment eligibility

**Status: experimental / pre-production. No production-qualified release is documented here.** No formal third-party security audit has been completed. Public source, CI, tests, and reproduced vectors are useful review evidence, but do not qualify contracts for real-value assets.

## Qualification gates

Before any deployment involving real assets, the exact source revision and composition should have:

- a completed independent security audit with findings resolved or explicitly accepted;
- production compiler/profile and dependency versions pinned and independently reproduced;
- the deployed governance, authority, verifier, proof-mode source, token, and reserve composition reviewed;
- tested operational procedures for key loss/compromise, proof unavailability, cancellation, activation, and incident response;
- external allocation authorization and completeness processes documented and independently reviewable;
- deployment-specific verification of addresses, bytecode, roots, and configuration.

Until those gates are met, use only local development or valueless test environments. No release tag or passing test suite should be read as production approval.
