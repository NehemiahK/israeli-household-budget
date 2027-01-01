# See it on your phone, at home

For the [Raspberry Pi setup](raspberry-pi.md). Phones on your home Wi-Fi can open the dashboard and
choose categories. Nothing else can be changed there, and there is no page for bank logins. It has its own password,
which a couple can share.

It doesn't work away from home. Don't open a port on your router for it.

## On the Pi

```
bash deploy/pi/phone.sh
```

It shows the address, the certificate file and a one-time setup code.

## On each phone

The certificate lets the phone check that it is really talking to your Pi. It works only for your
Pi's own name and address, and can't be used for any other website.

1. **Get the certificate to the phone** by AirDrop, a cable, or a message to yourself. It isn't secret.
2. **Install it.**
   - **iPhone:** open the file. In **Settings → General → VPN & Device Management**, choose **Budget at
     home** and install it. Then go to **Settings → General → About → Certificate Trust Settings** and
     turn it on.
   - **Android:** search Settings for **CA certificate** and choose the file. Names differ between phones.
     Android then says the network may be monitored, which it says for any certificate you add.
3. **Open the address** the Pi showed, such as `https://raspberrypi.local:8443`. If the name doesn't work, use
   the Pi's number instead, such as `https://192.168.1.20:8443`. The first phone enters the setup code and
   chooses the password.
4. **Add it to the home screen** from the browser's share or menu button. If you added it before it had its own
   icon, remove the old one and add it again.

If the page is open but asks again for the password, that's normal after a week without use.

**Updating from a version where phones could only look:** run `bash deploy/pi/phone.sh` again. Until then, a phone that tries
to save a category says so. Categories can be changed once the first sync after the update has run.

## Later

| To | On the Pi |
|---|---|
| Choose a new password | `npm run phone -- --reset-password`, then open the page and see the code with `journalctl -u budget-phone` |
| Renew the certificate, after about two years or if the Pi's number changed | `bash deploy/pi/phone.sh --new-certificate`, then install the new one on each phone |
| Turn it off | `sudo systemctl disable --now budget-phone` |

If a phone is lost, choose a new password. That signs out every phone.
