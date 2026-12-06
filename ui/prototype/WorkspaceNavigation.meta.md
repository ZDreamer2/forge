# WorkspaceNavigation.meta.md

Specification for creating and editing [WorkspaceNavigation.md](WorkspaceNavigation.md). Defines purpose, usage patterns, and constraints.

## WorkspaceNavigation.md goals and principles

- Defines destination switching, current-issue orientation, and issue-switching interactions as one header-focused contract
- Preserves server-specific context, explicit saved-setting changes, snapshot limitations, and usable review state during navigation failures
- Keeps inspection, freshness, and data reconciliation in architecture and API contracts while owning their browser presentation

## AiDocFormat

[BaseDoc format](AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md)

## MUST read before editing WorkspaceNavigation.md

- [StartSimple methodology](AI_DOC_PLUGIN/Theory/StartSimple.md) - Keeps navigation states tied to established production behavior rather than speculative framework design
- [UiSpec](UiSpec.md) - Owns shared review identity, Refresh, feedback, and scope invariants that this satellite applies
- [UI architecture](../docs/architecture.md) - Defines switcher, issue, configuration, and catalog ownership that presentation changes must preserve

## MAY read for additional context before editing WorkspaceNavigation.md

- [Demo guide](README.md) - Relevant when changing prototype destination or issue scenarios and their limitations
- [Presentation notes](DesignDecisions.md) - Relevant when navigation changes affect concrete header layout or status styling

## WorkspaceNavigation.md typical use context

### 💡 Distinct usage patterns for WorkspaceNavigation.md

#### Usage inherited from parent documentation

Inherits usage from [UiSpec](UiSpec.md); direct usage has not yet been observed. Agents should load it for workspace-switcher and current-issue tasks rather than unrelated comparison or tree work.

### Role WorkspaceNavigation.md serves during use

- Supplies the detailed destination, availability, current-issue, and production switcher-state contract
- Connects shared review principles to header navigation implementation and acceptance work
