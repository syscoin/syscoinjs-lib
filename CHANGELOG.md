# 2.1.2
NEVM mint proof construction now requires a type-6 Frame deposit and its
matching receipt. Drain older deposits before switching. This removes the
legacy proof builder and its three direct dependencies.

# 2.1.0
Use the wallet's signing profile to estimate P2MR fees and account for PoDA
payloads. Verify bridge mint inputs against the selected block and load proof
dependencies only when building a mint. Pin the existing Syscoin `eth-object`
revision for typed transactions.

# 1.0.280
Validate owned legacy prevout scripts in browser and native Buffer implementations.

# 1.0.277
Allow native hosts to provide their existing fetch transport and cancellation signal to fetchBackendAccount. Default callers retain the existing behavior.

# 1.0.0
Initial version