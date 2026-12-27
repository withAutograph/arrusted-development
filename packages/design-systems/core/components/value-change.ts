// Value-only controls accept either spelling. Native inputs reserve onChange for the event.
export type ValueChangeProps<T> =
  | {
      onValueChange: (value: T) => void;
      /** @deprecated Use onValueChange. */
      onChange?: (value: T) => void;
    }
  | {
      onValueChange?: (value: T) => void;
      /** @deprecated Use onValueChange. */
      onChange: (value: T) => void;
    };
