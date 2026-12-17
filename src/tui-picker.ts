import { PROVIDERS, type ProviderId } from "./providers/registry.ts";

export interface PickerOption {
  title: string;
  value: ProviderId;
  description: string;
}

export function pickerOptions(): PickerOption[] {
  return [...PROVIDERS].reverse().map((provider) => ({
    title: provider.label,
    value: provider.id,
    description: provider.disclosure,
  }));
}
