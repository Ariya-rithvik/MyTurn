import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FACE_DETAIL_KEYS, type FaceDetails } from '@myturn/protocol';
import PersonalSetup from './PersonalSetup.js';

it('learns a user-defined cue, requires a tap to append, and forgets at camera shutdown',()=>{
  const append=vi.fn();
  const base=Object.fromEntries(FACE_DETAIL_KEYS.map(k=>[k,0])) as FaceDetails;
  const ui=(jawOpen:number,id=1)=><PersonalSetup visible details={{...base,jawOpen}} draft="Let me finish."
    append={append} model={null} setModel={vi.fn()} locked={false} resetId={id}/>;
  const time=vi.spyOn(performance,'now').mockReturnValue(100);
  try {
    const {rerender}=render(ui(0));
    fireEvent.click(screen.getByText(/My silent cues/));
    const repeat=(start:number)=>{
      for(const value of [0,.01,.35,.7,.9,.6,.4,.1,0]) rerender(ui(value));
      time.mockReturnValue(start+800);
      fireEvent.click(screen.getByText('Finish cue'));
    };
    fireEvent.click(screen.getByText('Teach draft'));
    repeat(100);
    fireEvent.click(screen.getByText('Match a cue'));
    repeat(900);
    expect(append).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/Add to draft/));
    expect(append).toHaveBeenCalledWith('Let me finish.');
    rerender(ui(0,2));
    expect(screen.getByText('Match a cue')).toBeDisabled();
  } finally {time.mockRestore();}
});
