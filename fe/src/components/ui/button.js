import React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';

/**
 * Variants reflect the actions a POS actually needs, not generic web buttons.
 *  - default: primary navy CTA (Complete sale, Pay now)
 *  - secondary: brand gold CTA — distinct from navy, never a muted wash
 *  - success: affirmative (Mark paid, Confirm cash)
 *  - warning: send back / return for check
 *  - destructive: void / refund / remove / cancel
 *  - outline: navy-bordered secondary action (Hold sale, Print again)
 *  - ghost: low-emphasis toolbars (muted hover only)
 *  - link: inline navigation
 *
 * Sizes: `cashier` and `cashier-lg` enforce the 44/56-px touch-target rule
 * for tablet/POS use; everything else follows shadcn defaults.
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-semibold ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80 shadow-sm',
        success: 'bg-success text-success-foreground hover:bg-success/90 active:bg-success/80 shadow-sm',
        warning: 'bg-warning text-warning-foreground hover:bg-warning/90 active:bg-warning/80 shadow-sm',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80 shadow-sm',
        outline:
          'border-2 border-primary bg-background text-primary hover:bg-primary hover:text-primary-foreground',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-secondary/90 active:bg-secondary/80 shadow-sm',
        ghost: 'hover:bg-muted hover:text-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-3.5 py-1.5',
        sm: 'h-8 rounded-md px-2.5 text-xs',
        lg: 'h-10 rounded-md px-6 text-base',
        icon: 'h-9 w-9',
        cashier: 'h-12 px-5 text-base',         // 48px touch target
        'cashier-lg': 'h-16 px-6 text-lg',       // 64px — quick-cash / Pay
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

const Button = React.forwardRef(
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
