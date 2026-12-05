"use client";

import { ThemeColorPreference } from "@/lib/types/user-data";
import { THEME_COLOR_OPTIONS } from "@/lib/theme/theme-colors";
import { useThemeColor } from "@/components/providers/ThemeColorProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

function ThemeSwatch({ value }: { value: ThemeColorPreference }) {
  return <span className={`themeSwatch themeSwatch-${value}`} aria-hidden="true" />;
}

// USR-12 / USR-21 (UX2 F18): this card sits under "Appearance" inside
// Profile & Security. It used to be titled "Profile", repeat "Signed in as",
// and carry its own Role badge ("admin"/"user") that disagreed with the
// account menu's "Administrator"/"Member". Identity and role are now shown
// once, at the top of the page; this card is only the colour picker.
export function ProfileThemePanel() {
  const { themeColor, setThemeColor, loading } = useThemeColor();

  // Not disabled while saving: the colour applies the moment it is picked,
  // and the provider serialises saves so the latest pick is the one stored.
  // Locking every swatch until a slow appliance answered froze the picker
  // for 10-15 s after each click.
  function onSelectTheme(nextColor: ThemeColorPreference) {
    void setThemeColor(nextColor);
  }

  return (
    <div className="container">
      <Card>
        <CardHeader>
          <CardTitle>Accent colour</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-3">
            <div className="themePickerGrid">
              {THEME_COLOR_OPTIONS.map((option) => {
                const active = themeColor === option.value;
                return (
                  <Button
                    key={option.value}
                    type="button"
                    variant={active ? "default" : "outline"}
                    className="themePickerButton"
                    disabled={loading}
                    onClick={() => onSelectTheme(option.value)}
                  >
                    <ThemeSwatch value={option.value} />
                    <span>{option.label}</span>
                    {active ? <span className="themePickerActiveMark">Selected</span> : null}
                  </Button>
                );
              })}
            </div>
            {/* USR-21: the old hint named a usage dashboard that is parked
                (parkedRoutes.ts) and redirects home. */}
            <p className="text-xs text-muted-foreground">
              Changes the accent colour used across the app.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
