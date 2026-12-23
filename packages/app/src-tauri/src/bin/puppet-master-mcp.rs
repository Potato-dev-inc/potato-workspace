// The old file name of the MCP program. Agent configs written before the rename still start
// `puppet-master-mcp(.exe)`, so the installer keeps shipping this copy; it is the same program as
// `potato-workspace-mcp`. Nothing new is ever written pointing at it.
include!("potato-workspace-mcp.rs");
