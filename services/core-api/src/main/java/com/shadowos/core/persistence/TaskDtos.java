package com.shadowos.core.persistence;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.util.MultiValueMap;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

final class TaskDtos {
    private static final Pattern BOUNDARY_SPACE = Pattern.compile("(?U)\\A\\s+|\\s+\\z");
    private static final Pattern UUID_FORMAT = Pattern.compile(
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    private TaskDtos() {
    }

    record Task(UUID id, String title, boolean completed, Instant createdAt, Instant updatedAt) {}
    record Activity(UUID id, UUID taskId, String message, Instant createdAt) {}
    record Create(String title) {}
    record Patch(String title, Boolean completed) {}
    record Import(UUID sourceId, String title, boolean completed) {}
    record ImportResult(int imported, int skipped) {}
    record Results<T>(List<T> items, int page, int size, long total, boolean hasNext) {
        static <T> Results<T> from(Page<T> page) {
            return new Results<>(page.getContent(), page.getNumber(), page.getSize(),
                    page.getTotalElements(), page.hasNext());
        }
    }

    record Listing(String search, Boolean completed, PageRequest page) {
        static Listing parse(MultiValueMap<String, String> params, boolean tasks) {
            Set<String> allowed = tasks ? Set.of("search", "completed", "page", "size") : Set.of("page", "size");
            params.forEach((key, values) -> {
                if (!allowed.contains(key) || values.size() != 1) throw invalid("Invalid query parameters.");
            });
            String search = params.getFirst("search");
            if (search == null) search = "";
            if (search.length() > 200 || search.indexOf(0) >= 0) throw invalid("Invalid search text.");
            Boolean completed = switch (params.getFirst("completed")) {
                case null -> null;
                case "true" -> true;
                case "false" -> false;
                default -> throw invalid("Completed must be true or false.");
            };
            int page = number(params.getFirst("page"), 0, 0, 10000);
            int size = number(params.getFirst("size"), 20, 1, 100);
            return new Listing(trim(search), completed,
                    PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "createdAt", "id")));
        }
    }

    static Create create(JsonNode body) {
        fields(body, Set.of("title"));
        return new Create(title(body.path("title")));
    }

    static Patch patch(JsonNode body) {
        fields(body, Set.of("title", "completed"));
        if (body.isEmpty()) throw invalid("Supply a title or completion status.");
        return new Patch(body.has("title") ? title(body.path("title")) : null,
                body.has("completed") ? completed(body.path("completed")) : null);
    }

    static List<Import> imports(JsonNode body) {
        fields(body, Set.of("tasks"));
        JsonNode tasks = body.path("tasks");
        if (!tasks.isArray() || tasks.isEmpty() || tasks.size() > 100) {
            throw invalid("Supply between 1 and 100 tasks.");
        }
        List<Import> imports = new ArrayList<>();
        for (JsonNode task : tasks) {
            fields(task, Set.of("sourceId", "title", "completed"));
            JsonNode sourceId = task.path("sourceId");
            if (!sourceId.isTextual()) throw invalid("A source UUID is required.");
            imports.add(new Import(uuid(sourceId.asText()), title(task.path("title")),
                    completed(task.path("completed"))));
        }
        // Consistent claim order avoids deadlocks between overlapping imports.
        imports.sort(Comparator.comparing(Import::sourceId));
        return imports;
    }

    static UUID uuid(String value) {
        if (!UUID_FORMAT.matcher(value).matches()) throw invalid("A valid UUID is required.");
        return UUID.fromString(value);
    }

    private static void fields(JsonNode body, Set<String> allowed) {
        if (!body.isObject()) throw invalid("A JSON object is required.");
        for (Map.Entry<String, JsonNode> field : body.properties()) {
            if (!allowed.contains(field.getKey())) throw invalid("Unsupported request field.");
        }
    }

    private static String title(JsonNode node) {
        if (!node.isTextual()) throw invalid("A task title is required.");
        String title = node.asText();
        if (title.length() > 200 || title.indexOf(0) >= 0 || trim(title).isEmpty()) {
            throw invalid("Task titles must contain 1 to 200 characters.");
        }
        return trim(title);
    }

    private static String trim(String value) {
        return BOUNDARY_SPACE.matcher(value).replaceAll("");
    }

    private static boolean completed(JsonNode node) {
        if (!node.isBoolean()) throw invalid("Completed must be a JSON boolean.");
        return node.asBoolean();
    }

    private static int number(String value, int fallback, int min, int max) {
        if (value == null) return fallback;
        if (value.matches("[0-9]{1,5}")) {
            int parsed = Integer.parseInt(value);
            if (parsed >= min && parsed <= max) return parsed;
        }
        throw invalid("Pagination is out of bounds.");
    }

    private static ResponseStatusException invalid(String detail) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, detail);
    }
}
