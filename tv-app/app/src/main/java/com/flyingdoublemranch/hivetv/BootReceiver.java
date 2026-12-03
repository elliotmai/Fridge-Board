package com.flyingdoublemranch.hivetv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Opens Hive TV when the TV starts. Fire TV allows this. Newer Google TV
 * builds may block an app from opening itself at boot; there, set Hive TV
 * as the screensaver-free app you open first, or use the launcher.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !"android.intent.action.QUICKBOOT_POWERON".equals(a)) return;
        Intent open = new Intent(context, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { context.startActivity(open); } catch (RuntimeException ignored) { /* blocked by the system */ }
    }
}
