# ChangeReview.meta.md

Specification for creating and editing [ChangeReview.md](ChangeReview.md). Defines purpose, usage patterns, and constraints.

## ChangeReview.md goals and principles

- Defines the integrated tree, counter, signal, selection, folder-overview, and file-reading experience needed for change-review implementation
- Preserves workspace-relative identity and consistent aggregation across filtering, expansion, nested repositories, and selection
- Keeps canonical derivation and analysis semantics in architecture and API contracts while owning their presentation and interaction

## AiDocFormat

[BaseDoc format](AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md)

## MUST read before editing ChangeReview.md

- [StartSimple methodology](AI_DOC_PLUGIN/Theory/StartSimple.md) - Keeps the contract focused on established review behavior rather than additional views or speculative interactions
- [UiSpec](UiSpec.md) - Owns shared review identity, Refresh, feedback, and scope invariants that this satellite applies
- [UI architecture](../docs/architecture.md) - Defines navigator, viewer, and derived-state boundaries that interaction changes must preserve
- [Analysis API contract](../../server/docs/protocol/analysis.md) - Owns classification, importance, context, and signal semantics projected by the UI

## MAY read for additional context before editing ChangeReview.md

- [Demo guide](README.md) - Relevant when changing prototype fixtures, scenarios, or limitations
- [Presentation notes](DesignDecisions.md) - Relevant when behavioral changes affect concrete visual treatment or layout

## ChangeReview.md typical use context

### 💡 Distinct usage patterns for ChangeReview.md

#### Usage inherited from parent documentation

Inherits usage from [UiSpec](UiSpec.md); direct usage has not yet been observed. Agents should load it for navigator, selection-viewer, signal, counter, or diff-presentation tasks rather than unrelated header or comparison-source work.

### Role ChangeReview.md serves during use

- Supplies the detailed change-tree, aggregation, signal, selection, and file-presentation contract
- Connects shared review principles to navigator and viewer implementation and acceptance work
