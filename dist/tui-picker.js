import { PROVIDERS } from "./providers/registry.js";
export function pickerOptions() {
    return [...PROVIDERS].reverse().map((provider) => ({
        title: provider.label,
        value: provider.id,
        description: provider.disclosure,
    }));
}
