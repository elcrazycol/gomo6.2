import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type CommentSort = "newest" | "hot" | "oldest";

const OPTIONS: Array<{ value: CommentSort; label: string }> = [
  { value: "hot", label: "Горячие" },
  { value: "newest", label: "Новые" },
  { value: "oldest", label: "Старые" },
];

interface CommentSortControlProps {
  value: CommentSort;
  onChange: (value: CommentSort) => void;
}

/** Compact dropdown for comment sorting. */
export const CommentSortControl = ({ value, onChange }: CommentSortControlProps) => (
  <Select value={value} onValueChange={(next) => onChange(next as CommentSort)}>
    <SelectTrigger
      aria-label="Сортировка комментариев"
      className="h-7 w-auto gap-1.5 rounded-[2px] border-0 bg-foreground/[0.035] px-2 text-[11px] font-medium text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground focus:outline-none focus:ring-0 focus-visible:ring-1 focus-visible:ring-ring/30 [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:opacity-40"
    >
      <SelectValue />
    </SelectTrigger>
    <SelectContent align="start" className="min-w-[120px]">
      {OPTIONS.map((option) => (
        <SelectItem key={option.value} value={option.value} className="text-xs">
          {option.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);
