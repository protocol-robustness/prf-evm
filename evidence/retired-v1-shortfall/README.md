# Retired V1 Shortfall evidence

`historical-deployables/` preserves the 0.1.0 and 0.2.0 deployable bundles for
reproducibility. Both include `OnchainShortfallReserveV1` and
`SourceBoundProRataControllerV1`. They are historical evidence only and must
not be used for operational deployments.

The repository broadcast records for `LocalShortfallSnapshot.s.sol` are under
`broadcast/LocalShortfallSnapshot.s.sol/31337/`. They describe a local-chain
fixture, not evidence of a persistent production deployment.

The retired contract sources and their tests remain in `src/` and `test/`.
The legacy script source is retained as `LocalShortfallSnapshot.legacy.sol.txt`;
the active Forge script now reverts before deployment.
