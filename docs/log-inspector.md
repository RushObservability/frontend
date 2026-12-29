# How Rush displays an individual log

An engineer opening a collector error needs to see what failed, which process reported it, and what happened around it. In the example that prompted this change, the cause was buried after a large Kubernetes object. The service name occupied most of the header. The same attributes appeared in two views.

Rush now puts the message, caller, and reported error together. The timestamp stays beside the severity. The full service name has its own wrapping line. A single searchable field list shows where each value came from.

## What other log explorers do

These findings come from product documentation. The decisions in the last column are specific to Rush.

| Product | Documented behavior | Decision for Rush |
| --- | --- | --- |
| [Datadog](https://docs.datadoghq.com/logs/explorer/side_panel/) | Separates source context from event content and uses source identifiers to retrieve surrounding events. A trace ID can exist even if the trace was sampled out. | Keep the service visible, distinguish the log body from collected attributes, and allow investigation even when no trace loads. |
| [Grafana](https://grafana.com/docs/grafana/latest/visualizations/simplified-exploration/logs/view-logs/) | Offers inline and sidebar details. Loki distinguishes indexed labels, structured metadata, and parsed fields. Each row can carry query actions. | Keep the virtualized list in place and scope filters to actual log and resource attributes. A key parsed from message text might have no matching indexed field. |
| [Elastic Discover](https://www.elastic.co/docs/explore-analyze/discover/inspect-documents) | Supports searching for a key or value in one event, plus actions on individual fields and a JSON view. | Search locally across groups. Typing a pod name reveals its field, even in a collapsed group. Only the filter button reruns the log query. |
| [New Relic](https://docs.newrelic.com/docs/logs/ui-data/use-logs-ui/) | Provides a side pane, an inline view with JSON formatting, and a path from an associated trace to its waterfall. | Keep the trace link accessible from every view. Make formatting optional so an engineer can compare the raw line with the collector output. |
| [SigNoz](https://signoz.io/docs/userguide/logs_query_builder/) | Shows body, attributes, and resource data in a drawer. Handles nested JSON and lets users move between results or inspect nearby events. | Give message objects their own groups. Keep the fields that came from the collector separate. Allow stepping through matching results without closing the drawer. |
| [Axiom](https://axiom.co/docs/query-data/query-results) | Distinguishes previous and next results from the event in its surrounding stream. | Arrows move through the loaded, filtered list. Context runs a separate search around the selected event with user-chosen source fields. |
| [Dynatrace](https://docs.dynatrace.com/latest/news/saas/sprint-318) | Offers different filtering operators for long values and numbers in the log details menu. | Use exact matches for supported attributes and preserve quoted strings. Leave arbitrary payload content available to copy without promising unsupported query operators. |

## Reading a collector failure

1. **Overview** shows the failure and caller when the message matches the collector console format. For a JSON-only body it looks for message, msg, body, event, then error. It never infers a cause from severity alone.
2. **Fields** separates body values from log and resource attributes. For example, a service name embedded in a forwarded payload can identify a different service from the one that sent the record. The two values retain their original scopes.
3. **Raw** shows the original body. Format JSON and Wrap only affect display. Copy message always copies the original body, including whitespace.
4. **Context** starts with the service when present. The operator can narrow the search to a container or another identity and request up to 250 records on each side of the event within the selected time range.
5. **Previous and next** keep the investigation in the current list. Live refresh pauses while a log is open so a new row cannot silently replace the one being read.

## Limits and verification

Parsing happens when opening the drawer. The inspector handles a JSON object, an array, or text followed by a complete JSON object. Malformed payloads, unsafe integer IDs, inputs longer than 262,144 UTF-16 code units, and structures with more than 1,000 JSON values fall back to text. These limits bound the number of rows rendered from an untrusted message. The raw body remains available.

The browser tests cover the collector example, long service names, phone layouts, keyboard navigation, clipboard fidelity, nested field search, filtering, trace links, context, and retrying a detail request. The fixtures contain synthetic telemetry.
