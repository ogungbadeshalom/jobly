import * as React from 'react';
import { cn } from '../../lib/utils';

/** shadcn/ui Input themed to jobly tokens (keeps existing input styling). */
const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn('shad-input', className)}
      {...props}
    />
  )
);
Input.displayName = 'Input';

export { Input };
