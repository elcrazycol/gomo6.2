import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type CommentSort = "newest" | "hot" | "oldest";

const OPTIONS: Array<{ value: CommentSort; label: string }> = [
  { value: "newest", label: "Новые" },
  { value: "hot", label: "Горячие" },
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
      className="h-7 w-auto gap-1.5 rounded-full border-border/60 bg-background/60 px-2.5 text-[11px] font-medium text-muted-foreground hover:text-foreground focus:ring-1 focus:ring-primary/30"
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
