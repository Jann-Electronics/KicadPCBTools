# Toggle References

Shows or hides the reference designators of components.

![Toggle References previews which references stay visible](../images/toggle-references.png)

## How to use it

1. Select components, in KiCad or in the preview, or choose All components on the board.
2. Choose the action: Show, Hide or Invert, which shows the hidden references and hides the visible ones.
3. To change only some, open Advanced and uncheck types of component, such as R and C. While it is closed, it says how many types are left out.
4. Check the preview, front or back: yellow references will be shown, orange ones will be hidden, and gray ones are visible and do not change. Each one is drawn where it is on the board. The ones that are hidden and do not change are not drawn.
5. Press the button at the bottom, which says how many references change. One Ctrl+Z in KiCad undoes it.

In the preview, a click selects one, and a drag selects those with their center inside the rectangle. With Shift they are added to the selection, and with Ctrl they are added or taken away. A click on an empty place clears the selection. To move the view, drag with the middle or right button. It is the selection of KiCad, so what was selected there is replaced.

## Good to know

- The type of a component is the letters of its reference: R for R12.
- Components with hatched drawings or dimensions inside are not changed: KiCad would damage those drawings. The window names them.
- The groups inside a changed footprint are lost, because the whole footprint is written again. The window names those components first. The items stay.
