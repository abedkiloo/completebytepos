import { buttonVariants } from './button';

describe('button brand colors', () => {
  it('uses conspicuous primary navy and distinct secondary gold classes', () => {
    const primary = buttonVariants({ variant: 'default' });
    const secondary = buttonVariants({ variant: 'secondary' });
    const outline = buttonVariants({ variant: 'outline' });

    expect(primary).toContain('bg-primary');
    expect(primary).toContain('text-primary-foreground');
    expect(secondary).toContain('bg-secondary');
    expect(secondary).toContain('text-secondary-foreground');
    expect(secondary).not.toContain('bg-muted');
    expect(outline).toContain('border-primary');
    expect(outline).toContain('text-primary');
  });

  it('keeps ghost low-emphasis on muted, not brand gold', () => {
    const ghost = buttonVariants({ variant: 'ghost' });
    expect(ghost).toContain('hover:bg-muted');
    expect(ghost).not.toContain('bg-secondary');
  });
});
