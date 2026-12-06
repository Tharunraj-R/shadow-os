package com.shadowos.core.modules;

import java.util.List;
import java.util.Locale;

import com.shadowos.core.api.ApiPaths;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ModuleController {
    private static final List<Module> MODULES = List.of(
            "Brain", "Vision", "Voice", "Control", "Browser", "Memory", "Files", "Code",
            "Agents", "Security", "Automation", "Connect", "Sync", "Cloud", "Studio", "Marketplace"
    ).stream().map(name -> new Module("Shadow " + name, ModuleStatus.NOT_IMPLEMENTED)).toList();

    @GetMapping(ApiPaths.V1 + "/modules")
    List<Module> modules(
            @RequestParam(name = "name", required = false)
            @Size(max = 80)
            @Pattern(regexp = "(?sU).*\\S.*")
            String name) {
        if (name == null) {
            return MODULES;
        }
        String search = name.strip().toLowerCase(Locale.ROOT);
        return MODULES.stream()
                .filter(module -> module.name().toLowerCase(Locale.ROOT).contains(search))
                .toList();
    }

    enum ModuleStatus { NOT_IMPLEMENTED }

    record Module(String name, ModuleStatus status) {
    }
}
