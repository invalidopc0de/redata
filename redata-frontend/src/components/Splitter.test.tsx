import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Splitter } from './Splitter';

function harness(side: 'left' | 'right', width = 300) {
  const onWidthChange = vi.fn();
  render(
    <Splitter
      label="Channel tree width"
      side={side}
      width={width}
      min={200}
      max={500}
      onWidthChange={onWidthChange}
    />,
  );
  return {
    onWidthChange,
    separator: screen.getByRole('separator', { name: 'Channel tree width' }),
  };
}

describe('Splitter', () => {
  it('exposes separator semantics with a value for assistive tech', () => {
    const { separator } = harness('left');
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator).toHaveAttribute('aria-valuenow', '300');
    expect(separator).toHaveAttribute('aria-valuemin', '200');
    expect(separator).toHaveAttribute('aria-valuemax', '500');
    expect(separator).toHaveAttribute('tabindex', '0');
  });

  it('widens a left-side splitter with ArrowRight', async () => {
    const user = userEvent.setup();
    const left = harness('left');
    await user.click(left.separator);
    await user.keyboard('{ArrowRight}');
    expect(left.onWidthChange).toHaveBeenLastCalledWith(316);
    await user.keyboard('{ArrowLeft}');
    expect(left.onWidthChange).toHaveBeenLastCalledWith(284);
  });

  it('widens a right-side splitter with ArrowLeft', async () => {
    const user = userEvent.setup();
    const right = harness('right');
    await user.click(right.separator);
    await user.keyboard('{ArrowLeft}'); // widening the right-hand panel
    expect(right.onWidthChange).toHaveBeenLastCalledWith(316);
  });

  it('snaps to the clamps with Home/End', async () => {
    const user = userEvent.setup();
    const { onWidthChange, separator } = harness('left');
    await user.click(separator);
    await user.keyboard('{Home}');
    expect(onWidthChange).toHaveBeenLastCalledWith(200);
    await user.keyboard('{End}');
    expect(onWidthChange).toHaveBeenLastCalledWith(500);
  });

  it('ignores unrelated keys', async () => {
    const user = userEvent.setup();
    const { onWidthChange, separator } = harness('left');
    await user.click(separator);
    await user.keyboard('a');
    expect(onWidthChange).not.toHaveBeenCalled();
  });
});
