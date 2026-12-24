# server-hub.meta.md

Specification for creating and editing the [server hub API contract](../server-hub.md). Defines purpose, usage patterns, and constraints.

## server-hub.md goals and principles

- Enables server and client builders to implement hosted hub snapshots and selected-hub consumption without recovering probe, validation or freshness semantics from internal components.
- Owns the detailed `/server-hub/*` wire contract and hub reload reconciliation that the main API overview summarizes, while the overview retains shared HTTP rules and general configuration reload.
- Preserves strict independence between hosting a hub and consuming a selected hub, preventing implicit self-consumption, list relaying or cross-machine clock assumptions.
- Describes observable behavior independently of runtime support, release planning and internal scheduler implementation.

## AiDocFormat

[BaseDoc format](AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md)

## MUST read before editing server-hub.md

- [Workspace server API](../overview.md) - Owns shared HTTP access/failure rules, general configuration reload and the hub summaries that route readers here; edits keep both documents aligned without duplicating overview rules.
- [Application architecture](../../../../docs/architecture.md) - Owns startup host-role gating, independent consumer lifecycle and reload serialization boundaries that these endpoints expose.
- [StartSimple methodology](AI_DOC_PLUGIN/Theory/StartSimple.md) - Keeps hub wire semantics grounded in actual multi-workspace navigation rather than a general service registry.

## MAY read for additional context before editing server-hub.md

- [Server hub guide](../../../src/components/server-hub/docs/UnitGuide.md) - Relevant when probe reconciliation, consumer validation or background scheduling boundaries change.

## server-hub.md typical use context

### 💡 Distinct usage patterns for server-hub.md

#### Usage inherited from the API overview

`server-hub.md` is a satellite of the [workspace server API](../overview.md). Usage initially follows the overview's server-hub references and component guides; direct usage has not yet been observed.

### Role server-hub.md serves during use

- Normative reference for hosted server-hub inspection, selected-hub consumption and hub reload reconciliation.
- Detailed companion to the main API overview for server, UI and CLI builders.
