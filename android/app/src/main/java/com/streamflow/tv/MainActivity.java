package com.streamflow.tv;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(StreamFlowPlayerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
