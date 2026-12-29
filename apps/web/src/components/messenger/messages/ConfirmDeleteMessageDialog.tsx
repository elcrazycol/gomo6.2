import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function ConfirmDeleteMessageDialog({ open, onOpenChange, onConfirm }: Props) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        aria-describedby={undefined}
        className="z-[150] w-auto min-w-[240px] max-w-[320px] gap-4 rounded-2xl p-5"
        overlayClassName="z-[149] bg-black/20"
        style={{ animationDuration: "1ms" }}
      >
        <AlertDialogTitle className="text-center text-[15px] font-semibold leading-5">
          Вы хотите удалить это сообщение?
        </AlertDialogTitle>
        <AlertDialogFooter className="flex-row justify-center gap-2 sm:space-x-0">
          <AlertDialogAction
            className="rounded-full bg-destructive px-4 text-destructive-foreground hover:bg-destructive/90"
            onClick={onConfirm}
          >
            Удалить
          </AlertDialogAction>
          <AlertDialogCancel className="mt-0 rounded-full">
            Отмена
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
