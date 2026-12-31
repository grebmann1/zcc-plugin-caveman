// Only the host APIs used here that are missing from the generated CLI declarations.
declare module '@zana-ai/zcc-plugin-sdk/app' {
  export function useZccContext(): { projectId?: string | null };
}

declare module '@zana-ai/zcc-ui/popover-picklist' {
  export function PopoverPicklist<T extends string>(props: {
    ariaLabel: string;
    value: T;
    options: ReadonlyArray<{ value: T; label: string }>;
    onChange: (value: T) => void;
    placeholder?: string;
    disabled?: boolean;
    searchable?: boolean;
  }): import('react').ReactElement;
}
