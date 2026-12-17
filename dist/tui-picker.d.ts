import { type ProviderId } from "./providers/registry.ts";
export interface PickerOption {
    title: string;
    value: ProviderId;
    description: string;
}
export declare function pickerOptions(): PickerOption[];
