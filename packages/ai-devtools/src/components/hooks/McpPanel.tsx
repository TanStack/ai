import { For, Show } from 'solid-js'
import { useStyles } from '../../styles/use-styles'
import type {
  MCPServerSnapshot,
  MCPToolSnapshot,
} from '@tanstack/ai-event-client'
import type { Component } from 'solid-js'

function toolFlags(tool: MCPToolSnapshot): Array<string> {
  return [
    ...(tool.readOnly ? ['read-only'] : []),
    ...(tool.destructive ? ['destructive'] : []),
    ...(tool.lazy ? ['lazy'] : []),
    ...(tool.needsApproval ? ['needs approval'] : []),
  ]
}

export const McpPanel: Component<{
  servers: Array<MCPServerSnapshot> | undefined
}> = (props) => {
  const styles = useStyles()

  return (
    <div
      class={styles().memoryPanel.container}
      data-testid="ai-devtools-mcp-panel"
    >
      <For
        each={props.servers}
        fallback={
          <div class={styles().memoryPanel.empty}>
            No MCP servers on this run. Pass `mcp: {'{ clients }'}` to `chat()`
            and each server shows up here with its tools. Your server sends this
            only when `NODE_ENV` is `development`.
          </div>
        }
      >
        {(server) => (
          <section
            class={styles().memoryPanel.section}
            data-testid="ai-devtools-mcp-server"
          >
            <div class={styles().memoryPanel.rowHeader}>
              <span class={styles().memoryPanel.rowText}>
                {server.name ?? server.prefix ?? 'MCP server'}
              </span>
              <span>{server.version}</span>
              <Show when={server.prefix}>
                <span class={styles().memoryPanel.badge}>
                  prefix: {server.prefix}
                </span>
              </Show>
              <Show when={server.agent}>
                <span class={styles().memoryPanel.badge}>
                  agent: {server.agent}
                </span>
              </Show>
              <span class={styles().memoryPanel.time}>
                {server.tools.length === 1
                  ? '1 tool'
                  : `${server.tools.length} tools`}
              </span>
            </div>
            <Show when={server.error}>
              <div
                class={`${styles().memoryPanel.row} ${styles().memoryPanel.rowError}`}
                data-testid="ai-devtools-mcp-error"
              >
                <div class={styles().memoryPanel.rowText}>{server.error}</div>
              </div>
            </Show>
            <div class={styles().memoryPanel.list}>
              <For each={server.tools}>
                {(tool) => (
                  <div
                    class={styles().memoryPanel.row}
                    data-testid="ai-devtools-mcp-tool"
                  >
                    <div class={styles().memoryPanel.rowHeader}>
                      <span class={styles().memoryPanel.badge}>
                        {tool.name}
                      </span>
                      <For each={toolFlags(tool)}>
                        {(flag) => <span>{flag}</span>}
                      </For>
                    </div>
                    <span class={styles().memoryPanel.sectionEmpty}>
                      {tool.description}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </section>
        )}
      </For>
    </div>
  )
}
