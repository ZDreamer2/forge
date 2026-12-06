# ComparisonSelection.meta.md

Specification for creating and editing [ComparisonSelection.md](ComparisonSelection.md). Defines purpose, usage patterns, and constraints.

## ComparisonSelection.md goals and principles

- Defines the source-selection and comparison-review interactions needed when working on comparison picker, routing, and patch-review integration
- Preserves requested comparison identity, noninterruptive configuration, explicit recovery, and the distinction between synthetic and implementation changes
- Keeps application data ownership and URL validation in architecture and API contracts while owning user-facing behavior

## AiDocFormat

[BaseDoc format](AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md)

## MUST read before editing ComparisonSelection.md

- [StartSimple methodology](AI_DOC_PLUGIN/Theory/StartSimple.md) - Keeps the contract focused on established comparison behavior rather than speculative sources or failure cases
- [UiSpec](UiSpec.md) - Owns shared review identity, Refresh, feedback, and scope invariants that this satellite applies
- [UI architecture](../docs/architecture.md) - Defines component and data-owner boundaries that interaction changes must preserve
- [Server API contract](../../server/docs/protocol/overview.md) - Owns comparison and patch data semantics assumed by the UI contract

## MAY read for additional context before editing ComparisonSelection.md

- [Demo guide](README.md) - Relevant when changing prototype comparison scenarios or their limitations
- [Presentation notes](DesignDecisions.md) - Relevant when interaction changes affect concrete picker or dialog presentation

## ComparisonSelection.md typical use context

### 💡 Distinct usage patterns for ComparisonSelection.md

#### Usage inherited from parent documentation

Inherits usage from [UiSpec](UiSpec.md); direct usage has not yet been observed. Agents should load it for comparison-selection and patch-review tasks rather than unrelated navigation or tree work.

### Role ComparisonSelection.md serves during use

- Supplies the detailed comparison-source, dialog, URL, refresh, and file-observation interaction contract
- Connects shared review principles to comparison-specific implementation and acceptance work
