import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '../../lib/utils';

/** shadcn/ui Switch themed to jobly tokens (--accent when on). */
const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn('shad-switch', className)}
    {...props}
  >
    <SwitchPrimitive.Thumb className="shad-switch-thumb" />
  </SwitchPrimitive.Root>
));
Switch.displayName = 'Switch';

export { Switch };
