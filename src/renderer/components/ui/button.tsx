import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

/**
 * shadcn/ui Button, themed to jobly's existing tokens (--surface2 hover,
 * --accent primary, --danger destructive, --radius-*). No visual redesign —
 * the app's own classes still work alongside.
 */
const buttonVariants = cva(
  'shad-btn inline-flex items-center justify-center gap-1 whitespace-nowrap text-sm font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'shad-btn-default',
        destructive: 'shad-btn-destructive',
        outline: 'shad-btn-outline',
        secondary: 'shad-btn-secondary',
        ghost: 'shad-btn-ghost',
        link: 'shad-btn-link'
      },
      size: {
        default: 'shad-size-default',
        sm: 'shad-size-sm',
        lg: 'shad-size-lg',
        icon: 'shad-size-icon'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };
