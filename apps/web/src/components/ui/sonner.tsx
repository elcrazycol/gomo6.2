import { useTheme } from "next-themes";
import { Toaster as Sonner, toast } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // Notifications live under the fixed app header (not at the bottom,
      // where they collided with the bottom nav / home indicator), fade out
      // quickly, expose a real close button, and dismiss on a short swipe in
      // any direction.
      position="top-center"
      offset={{ top: "calc(var(--app-header-height, 60px) + 12px)" }}
      mobileOffset={{ top: "calc(var(--app-header-height, 60px) + 10px)", left: 12, right: 12 }}
      duration={2200}
      closeButton
      swipeDirections={["top", "right", "bottom", "left"]}
      containerAriaLabel="Уведомления"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster, toast };
