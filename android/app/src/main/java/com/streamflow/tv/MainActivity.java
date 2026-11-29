package com.streamflow.tv;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean isTelevisionDevice() {
        UiModeManager uiModeManager = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
            return true;
        }
        PackageManager pm = getPackageManager();
        if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) {
            return true;
        }
        return !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(StreamFlowPlayerPlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings settings = getBridge().getWebView().getSettings();
            String ua = settings.getUserAgentString();
            String tag = isTelevisionDevice() ? "StreamFlowTV/1.0" : "StreamFlowMobile/1.0";
            if (ua != null && !ua.contains(tag)) {
                settings.setUserAgentString(ua + " " + tag);
            }
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // Make sure the WebView owns D-pad focus after launch/resume on Android TV
        if (isTelevisionDevice() && getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.requestFocus();
        }
    }
}
