# Impedance Profiles

Calculates the track width, and the gap of a pair, for a target impedance from the stackup of the board. A profile can become a net class, and the routed tracks of that class can be resized to match.

![Impedance Profiles shows a 90 ohm differential pair and its field](../images/impedance-profiles.png)

## How to use it

1. Press New profile. It starts as a 50 ohm single line with the width calculated for your board. Without a name, it is called by its type and target.
2. Choose the line type: single or differential, coplanar or not, and the target.
3. In Layers, check the copper layers where the line can run. Each one has its own width, gap, reference plane and impedance in its row.
4. Use Fit width or Fit gap to reach the target, or type the values yourself.
5. In On your board, choose a net class or create one. The table shows what is not right yet, and the button at the bottom says what it will change.

The list of profiles tells how each one is on the board. The drawing shows the layer you click, and looking at a layer changes nothing.

## Results

The solver gives the impedance (differential and common for pairs), the delay, the effective Dk, the inductance and the capacitance per length, and draws the cross section. The electric field can be hidden.

## Net classes and routed tracks

- KiCad keeps one width and one gap per net class, for every layer. The class gets the values of the first layer in use. If the layers need different values, you choose which one.
- Applying can also resize the routed tracks of the class, each with the width of its layer. You can leave out a width, for thin stretches that reach a pad.
- In a pair, both tracks move to leave the gap of the profile. Pads, vias and crossings do not move, and what does not fit stays as it was. The same goes for a pair that would leave a via or a branch behind. The short tracks inside a pad or a via are not measured as a pair.
- Locked tracks do not change. The ones in length tuning patterns only change if you ask for it, and then they have to be tuned again.
- The distance to ground of a coplanar line is the clearance of the class, unless you type another.

## Good to know

- The tool warns when a width is below the minimum of the board, when a reference layer has no copper zone, when routed tracks run where it has no copper and when the board has no stackup of its own.
- The stackup comes from Board Setup > Physical Stackup and is not edited here. The result depends on it: check the thickness and Dk with your manufacturer.
- Profiles are saved next to the project in `pcb_tools.json`. Save the board first.
- Compared with Altium, the impedance differs by less than 1% and the delay by 1 to 4%. Losses, roughness and copper resistance are not calculated.
- KiCad 10 Tuning Profiles cannot be created through the API, so the profile is written into the net class.
