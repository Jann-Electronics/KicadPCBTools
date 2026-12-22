# Impedance Profiles

Calculates the track width, and the gap of a pair, for a target impedance from the stackup of the board. A profile can become a net class, and the routed tracks of that class can be resized to match.

![Impedance Profiles shows a 90 ohm differential pair and its field](../images/impedance-profiles.png)

## How to use it

1. Start from a 50 ohm single, 90 ohm pair or 100 ohm pair profile, or edit one. The width is calculated for your board.
2. In the table, check the copper layers where the line can run. Each layer gets its own width, impedance and error from the target.
3. Choose the line type: single or differential, coplanar or not, and the reference planes.
4. Use Fit width or Fit gap to reach the target, or type the values yourself.
5. In Net class, create a class with the profile, or apply it to an existing one.

## Results

The solver gives the impedance (differential and common for pairs), the delay, the effective Dk, the inductance and the capacitance per length, and draws the field in the cross section.

## Net classes and routed tracks

- KiCad keeps one width and one gap per net class, for every layer. The class gets the values of the layer you choose.
- Applying can also resize the routed tracks of the class, each with the width of its layer. You can leave out a width, for thin stretches that reach a pad.
- In a pair, both tracks move to leave the gap of the profile. Pads, vias and crossings do not move, and what does not fit stays as it was. The same goes for a pair that would leave a via or a branch behind.
- Locked tracks do not change. The ones in length tuning patterns only change if you ask for it, and then they have to be tuned again.
- The distance to ground of a coplanar line is the clearance of the class, unless you type another.

## Good to know

- The tool warns when a width is below the minimum of the board, when a reference layer has no copper zone, when routed tracks run where it has no copper and when the board has no stackup of its own.
- The stackup comes from Board Setup > Physical Stackup and is not edited here. The result depends on it: check the thickness and Dk with your manufacturer.
- Profiles are saved next to the project in `impedance_profiles.json`. Save the board first.
- Compared with Altium, the impedance differs by less than 1% and the delay by 1 to 4%. Losses, roughness and copper resistance are not calculated.
- KiCad 10 Tuning Profiles cannot be created through the API, so the profile is written into the net class.
