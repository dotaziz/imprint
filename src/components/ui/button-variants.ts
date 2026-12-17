import { cva, type VariantProps } from 'class-variance-authority';

// Adapted from shadcn/ui's Base UI button, with Imprint's sizes and semantic classes.
// https://ui.shadcn.com/r/styles/base-nova/button.json
export const buttonVariants = cva('ui-button', {
  variants: {
    variant: {
      primary: 'ui-button-primary',
      secondary: 'ui-button-secondary',
      outline: 'ui-button-outline',
      destructive: 'ui-button-destructive',
      ghost: 'ui-button-ghost',
      icon: 'ui-button-icon',
      plain: 'ui-button-plain',
    },
    size: { default: 'ui-button-default', sm: 'ui-button-sm', lg: 'ui-button-lg', icon: 'ui-button-square' },
  },
  defaultVariants: { variant: 'primary', size: 'default' },
});

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;
export type ButtonVariant = NonNullable<ButtonVariantProps['variant']>;
export type ButtonSize = NonNullable<ButtonVariantProps['size']>;
